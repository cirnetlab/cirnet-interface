import type { ComponentPose, MountBinding, Point3 } from '../../types/circuit'
import { getPartForType, getPartForModule, MM_TO_WORLD, type PinnedPartDescriptor } from '../../data/partCatalog'
import { getBreadboardTopology, type BreadboardTopology, type BreadboardContact } from '../connectivity/BreadboardTopology'
import { moduleLocalToWorld, moduleWorldPose, worldToModuleLocal } from './modulePose'
import { bodiesOverlap, moduleBodyEnvelope, moduleLeadsHitBody, moduleLeadsIntersect, moduleRigidLeadSegments } from './flexibleGeometry'

const EPS = 0.00001
export interface MountCandidate {
  boardId: string; position: Point3; rotation: number; valid: boolean; reason: string
  mount: MountBinding; pins: { pinId: string; position: Point3; contactId: string | null; valid: boolean }[]
}
const distance = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const point = (p: readonly number[]): Point3 => ({ x: p[0], y: p[1], z: p[2] })
const norm = (n: number) => ((n % 360) + 360) % 360
const pinPoint = (p: { positionMm: Point3 }) => ({ x: p.positionMm.x * MM_TO_WORLD, y: p.positionMm.y * MM_TO_WORLD, z: p.positionMm.z * MM_TO_WORLD })
const contactIndices = new WeakMap<BreadboardTopology, Map<string, BreadboardContact>>()
const coordinateKey = (p: Point3) => [p.x, p.y, p.z].map(n => Math.round(n * 10000)).join(',')
function contactAt(topology: BreadboardTopology, position: Point3) {
  let index = contactIndices.get(topology)
  if (!index) { index = new Map(topology.contacts.map(c => [coordinateKey(point(c.localPosition)), c])); contactIndices.set(topology, index) }
  const contact = index.get(coordinateKey(position))
  return contact && distance(position, point(contact.localPosition)) < EPS ? contact : undefined
}

function inspectMount(module: ComponentPose, board: ComponentPose, mount: MountBinding, modules: ComponentPose[]): { pins: MountCandidate['pins']; reason: string } {
  const part = getPartForType(module.type, mount), topology = getBreadboardTopology(board.type)
  if (!part || !topology || !part.package.footprint.mountable) return { pins: [], reason: 'This part has no breadboard footprint.' }
  const pose = { position: mount.pose.position, rotation: mount.pose.rotation }
  let reason = ''
  if (part.package.footprint.bridgeCenterGap && (Math.min(norm(pose.rotation), Math.abs(norm(pose.rotation) - 180), 360 - norm(pose.rotation)) > EPS || Math.abs(pose.position.z) > EPS)) reason = 'DIP must bridge the center gap, aligned with the board.'
  const occupied = new Set(modules.filter(item => item.id !== module.id && item.mount?.boardId === board.id).flatMap(item => item.mount!.contacts.map(c => c.contactId)))
  const used = new Set<string>()
  const pins = part.package.pins.map(pin => {
    const local = moduleLocalToWorld(pinPoint(pin), pose)
    const contact = contactAt(topology, local)
    const valid = !!contact && !occupied.has(contact.contactId) && !used.has(contact.contactId)
    if (contact) used.add(contact.contactId)
    if (!valid && !reason) reason = contact ? 'A physical hole is already occupied.' : `Pin ${pin.number} does not fit a hole.`
    return { pinId: pin.id, position: moduleLocalToWorld(local, board), contactId: contact?.contactId ?? null, valid }
  })
  // Full three-dimensional envelopes are shared with flexible authoring.
  const candidateModule: ComponentPose = { ...module, mount }
  delete candidateModule.position; delete candidateModule.rotation
  const context = modules.filter(item => item.id !== module.id).concat(candidateModule)
  if(!reason&&part.package.boardInsertion){
    const conductorCandidate={...candidateModule,mount:{...mount,contacts:pins.map(pin=>({kind:'pin-contact' as const,version:1 as const,pinId:pin.pinId,contactId:pin.contactId!}))}}
    try{moduleRigidLeadSegments(conductorCandidate,context)}catch(error){return{pins,reason:error instanceof Error?error.message:'Invalid mechanical conductor geometry.'}}
  }
  const candidateBody = moduleBodyEnvelope(candidateModule, context)
  if (candidateBody) for (const other of modules) {
    if (other.id === module.id || other.id === board.id) continue
    const body = moduleBodyEnvelope(other, modules)
    if (body && (bodiesOverlap(candidateBody, body) || moduleLeadsHitBody(candidateModule, context, body)) || moduleLeadsHitBody(other, context, candidateBody) || moduleLeadsIntersect(candidateModule, other, context)) { reason ||= 'Component bodies or leads would overlap.'; break }
  }
  return { pins, reason }
}

export function solveMounting(type: string, desired: Point3, rotation: number, modules: ComponentPose[], activeId = 'PLACE', pinned?: PinnedPartDescriptor): MountCandidate | null {
  const existing = pinned ? undefined : modules.find(module => module.id === activeId && module.type === type)
  const part = existing ? getPartForModule(existing) : getPartForType(type, pinned)
  if (!part?.package.footprint.mountable || !part.package.pins.length) return null
  let best: MountCandidate | null = null, bestDistance = Infinity
  for (const board of modules) {
    const topology = getBreadboardTopology(board.type)
    if (!topology || board.mount) continue
    const local = worldToModuleLocal(desired, board)
    const xs = topology.contacts.map(c => c.localPosition[0]), zs = topology.contacts.map(c => c.localPosition[2])
    if (local.x < Math.min(...xs) - .3 || local.x > Math.max(...xs) + .3 || local.z < Math.min(...zs) - .3 || local.z > Math.max(...zs) + .3) continue
    const relativeRotation = norm(rotation - (board.rotation ?? 0))
    const anchor = moduleLocalToWorld(pinPoint(part.package.pins[0]), { rotation: relativeRotation })
    // Snap a rigid footprint anchor once. Every lead must then fit simultaneously.
    const contacts = [...topology.contacts].sort((a, b) => Math.hypot(a.localPosition[0] - anchor.x - local.x, a.localPosition[2] - anchor.z - local.z) - Math.hypot(b.localPosition[0] - anchor.x - local.x, b.localPosition[2] - anchor.z - local.z))
    for (const contact of contacts.slice(0, 16)) {
      const position = { x: contact.localPosition[0] - anchor.x, y: contact.localPosition[1] - anchor.y, z: contact.localPosition[2] - anchor.z }
      const mount: MountBinding = { kind: 'breadboard', version: 1, boardId: board.id, partId: part.id, partRevision: part.revision, packageId: part.package.id, packageRevision: part.package.revision, pose: { position, rotation: relativeRotation }, contacts: [] }
      const result = inspectMount({ id: activeId, type }, board, mount, modules)
      mount.contacts = result.pins.filter(p => p.contactId).map(p => ({ kind: 'pin-contact', version: 1, pinId: p.pinId, contactId: p.contactId! }))
      const world = moduleLocalToWorld(position, board), d = Math.hypot(world.x - desired.x, world.z - desired.z) + (result.reason ? 100 : 0)
      if (d < bestDistance) { bestDistance = d; best = { boardId: board.id, position: world, rotation, valid: !result.reason, reason: result.reason, mount, pins: result.pins } }
    }
  }
  return best
}
