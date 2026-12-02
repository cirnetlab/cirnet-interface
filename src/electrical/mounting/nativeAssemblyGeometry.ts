import { MM_TO_WORLD, packageLeadCollisionRadiusMm, type PartDefinition } from '../../data/partCatalog'
import type { NativeAssembly, NativeBoardChoice } from '../../components/workbench/execution/nativeDesign'
import type { Point3 } from '../../types/circuit'
import { insertionContinuation, validateBoardConductorSegment } from '../../geometry/breadboard/BreadboardMechanicalProfile'
import { breadboardTypeForRevision, getBreadboardContact, getBreadboardTopology } from '../connectivity/BreadboardTopology'
import {
  addPoint, bodiesOverlap, dotPoint, leadSegmentsHitBody, leadSegmentsIntersect, pointDistance,
  rotationMatrix, scalePoint, subtractPoint, transformPoint,
  type BodyEnvelope, type FlexibleGeometry, type Matrix3,
} from './flexibleGeometry'
import { rigidPackageLeadSegments, type RigidLeadSegment } from './rigidPackageLeads'

type Placement = NativeAssembly['placements'][number]
type Contact = NonNullable<Placement['mount']>['contacts'][number]
interface Frame { origin: Point3; linear: Matrix3 }
export interface PlacementGeometry { body: BodyEnvelope; leads: RigidLeadSegment[] }

const identity = rotationMatrix({ x: 0, y: 0, z: 0 })
const axes = ['x', 'y', 'z'] as const
const tolerance = .0001 * MM_TO_WORLD
const vector = (x: number, y: number, z: number): Point3 => ({ x, y, z })
export const nativeWorldUnits = ([x, y, z]: readonly [number, number, number]): Point3 =>
  scalePoint(vector(x, y, z), MM_TO_WORLD)
export const catalogContactId = (id: string): string =>
  id.replace(/_(c|u)/g, (_, token: string) => token === 'c' ? ':' : '_')
export const nativeContactId = (id: string): string =>
  id.replace(/[_:]/g, character => character === ':' ? '_c' : '_u')
const column = (matrix: Matrix3, axis: typeof axes[number]) => vector(matrix[0][axis], matrix[1][axis], matrix[2][axis])
const into = (frame: Frame, point: Point3): Point3 => addPoint(frame.origin, transformPoint(frame.linear, point))

function worldFrame(placement: Placement): Frame {
  const matrix = placement.transform
  return {
    origin: nativeWorldUnits(placement.position),
    linear: matrix ? [vector(matrix[0], matrix[1], matrix[2]), vector(matrix[3], matrix[4], matrix[5]),
      vector(matrix[6], matrix[7], matrix[8])] : identity,
  }
}

function compose(parent: Frame, child: Frame): Frame {
  const [a, b, c] = axes.map(axis => transformPoint(parent.linear, column(child.linear, axis)))
  return { origin: into(parent, child.origin), linear: [vector(a.x, b.x, c.x), vector(a.y, b.y, c.y), vector(a.z, b.z, c.z)] }
}

function orthogonalAxes(frame: Frame) {
  const columns = axes.map(axis => column(frame.linear, axis))
  const scales = columns.map(v => Math.hypot(v.x, v.y, v.z))
  if (scales.some(length => !Number.isFinite(length) || length <= 0)) throw Error('The assembly transform cannot be used for clearance.')
  const basis = columns.map((v, index) => scalePoint(v, 1 / scales[index]))
  if (Math.max(Math.abs(dotPoint(basis[0], basis[1])), Math.abs(dotPoint(basis[0], basis[2])),
    Math.abs(dotPoint(basis[1], basis[2]))) > 1e-6) throw Error('The sheared assembly transform cannot be used for clearance.')
  return { basis, scales }
}

export function planNativeMountedContacts(
  placement: Placement, board: Placement, definition: NativeBoardChoice,
  translationMm: readonly [number, number, number], degrees: number, snap: boolean,
) {
  const type = breadboardTypeForRevision(definition.board, definition.revision)
  const topology = type && getBreadboardTopology(type), mapping = definition.catalog_contacts
  if (!type || !topology || !mapping || placement.mount?.board !== board.id) throw Error('The exact supporting board is unavailable.')
  const { basis, scales } = orthogonalAxes(worldFrame(board))
  const displacement = nativeWorldUnits(translationMm)
  const local = basis.map((axis, index) => dotPoint(axis, displacement) / scales[index])
  const pitch = topology.pitch
  const offset = vector(snap ? Math.round(local[0] / pitch) * pitch : local[0], local[1],
    snap ? Math.round(local[2] / pitch) * pitch : local[2])
  const pivot = nativeWorldUnits(placement.local_pose.translation_mm)
  const turn = rotationMatrix({ x: 0, y: degrees, z: 0 })
  const apply = (point: Point3) => addPoint(addPoint(pivot, offset), transformPoint(turn, subtractPoint(point, pivot)))
  const nativeId = new Map(Object.entries(mapping).map(([native, catalog]) => [catalog, native]))
  const contacts = placement.mount.contacts.map(binding => {
    const old = getBreadboardContact(type, mapping[binding.contact])
    if (!old) throw Error('A mounted terminal has no exact source contact.')
    const target = apply(vector(...old.localPosition))
    const candidate = topology.contacts.find(({ localPosition }) => pointDistance(target, vector(...localPosition)) <= tolerance)
    const contact = candidate && nativeId.get(candidate.contactId)
    if (!contact) throw Error('The mounted transform must land every terminal on exact board contacts.')
    return { terminal: binding.terminal, contact }
  })
  return { apply, contacts, type }
}

function body(part: PartDefinition, frame: Frame, centered: boolean): BodyEnvelope {
  const { basis, scales } = orthogonalAxes(frame)
  const dimensions = axes.map((axis, index) => part.package.bodyMm[axis] * MM_TO_WORLD * scales[index] / 2)
  const offset = (part.package.standoffMm + part.package.bodyMm.y / 2) * MM_TO_WORLD
  return {
    center: centered ? frame.origin : into(frame, vector(0, offset, 0)),
    axes: basis,
    half: vector(dimensions[0], dimensions[1], dimensions[2]),
  }
}

function worldLeads(leads: RigidLeadSegment[], frame: Frame): RigidLeadSegment[] {
  const { scales } = orthogonalAxes(frame)
  const scale = Math.max(...scales)
  return leads.map(segment => ({ start: into(frame, segment.start), end: into(frame, segment.end), radius: segment.radius * scale }))
}

function rigidMountedLeads(part: PartDefinition, boardType: string, contacts: readonly Contact[], local: Frame) {
  const shape = part.package.shape
  if (!part.package.boardInsertion || !shape) return rigidPackageLeadSegments(part)
  const section = shape.leadSection
  const radius = (section.kind === 'round' ? section.widthMm : Math.hypot(section.widthMm, section.thicknessMm)) * MM_TO_WORLD / 2
  return part.package.pins.flatMap(pin => {
    const binding = contacts.find(contact => contact.terminal === pin.id)
    if (!binding) throw Error('The mounted terminal has no exact board contact.')
    const contact = catalogContactId(binding.contact)
    const continuation = insertionContinuation(boardType, contact, radius)
    const segments = rigidPackageLeadSegments({ ...part, package: { ...part.package, pins: [pin] } }, continuation.length)
    for (const segment of segments) {
      validateBoardConductorSegment(boardType, contact, into(local, segment.start), into(local, segment.end), segment.radius)
    }
    return segments
  })
}

export function nativeRigidMount(part: PartDefinition, board: Placement, definition: NativeBoardChoice, anchor: string, quarterTurns: number) {
  const type = breadboardTypeForRevision(definition.board, definition.revision)
  const mapping = definition.catalog_contacts
  const topology = type && getBreadboardTopology(type)
  const first = part.package.footprint.mountable && part.package.pins[0]
  const socket = type && mapping && getBreadboardContact(type, mapping[anchor])
  if (!type || !topology || !first || !socket || !Number.isInteger(quarterTurns) || quarterTurns < 0 || quarterTurns > 3) {
    throw Error('Choose a supported rigid footprint, board contact and quarter-turn orientation.')
  }
  const linear = rotationMatrix({ x: 0, y: quarterTurns * 90, z: 0 })
  const anchorPosition = vector(...socket.localPosition)
  const local = { origin: subtractPoint(anchorPosition, transformPoint(linear, scalePoint(first.positionMm, MM_TO_WORLD))), linear }
  if (part.package.footprint.bridgeCenterGap && (quarterTurns % 2 || Math.abs(local.origin.z) > tolerance)) {
    throw Error('DIP packages must bridge the center gap, aligned with the board.')
  }
  const nativeId = new Map(Object.entries(mapping).map(([native, catalog]) => [catalog, native]))
  const contacts = part.package.pins.map(pin => {
    const terminal = into(local, scalePoint(pin.positionMm, MM_TO_WORLD))
    const contact = topology.contacts.find(({ localPosition }) =>
      axes.every((axis, index) => Math.abs(terminal[axis] - localPosition[index]) <= tolerance))
    const id = contact && nativeId.get(contact.contactId)
    if (!id) throw Error(`Terminal ${pin.id} does not fit a board contact.`)
    return { terminal: pin.id, contact: id }
  })
  const world = compose(worldFrame(board), local)
  return {
    contacts,
    geometry: { body: body(part, world, false), leads: worldLeads(rigidMountedLeads(part, type, contacts, local), world) },
  }
}

export function nativeRigidPlacementGeometry(part: PartDefinition, placement: Placement, board?: Placement): PlacementGeometry {
  const frame = worldFrame(placement)
  let leads = rigidPackageLeadSegments(part)
  if (placement.mount) {
    const boardType = board?.board && breadboardTypeForRevision(board.board.id, board.board.revision)
    if (!boardType) throw Error(`The exact mounting board for ${placement.name} is unavailable.`)
    // The committed rigid pose is quarter-turn yaw. Derive it from the stored quaternion.
    const [, y, , w] = placement.local_pose.rotation_xyzw
    const local = {
      origin: nativeWorldUnits(placement.local_pose.translation_mm),
      linear: rotationMatrix({ x: 0, y: 2 * Math.atan2(y, w) * 180 / Math.PI, z: 0 }),
    }
    leads = rigidMountedLeads(part, boardType, placement.mount.contacts, local)
  }
  return { body: body(part, frame, false), leads: worldLeads(leads, frame) }
}

export function nativeFlexiblePlacementGeometry(part: PartDefinition, geometry: FlexibleGeometry, board: Placement): PlacementGeometry {
  const frame = worldFrame(board)
  const bounds = compose(frame, { origin: geometry.position, linear: geometry.matrix })
  const radius = packageLeadCollisionRadiusMm(part.package) * MM_TO_WORLD
  const leads = geometry.leads.flatMap(({ path }) =>
    path.samples.slice(1).map((end, index) => ({ start: path.samples[index], end, radius: radius + path.sampleError })))
  return { body: body(part, bounds, true), leads: worldLeads(leads, frame) }
}

export function assertNativeClearance(candidate: string, geometry: PlacementGeometry, scene: readonly { id: string; geometry: PlacementGeometry }[]) {
  for (const item of scene) {
    if (item.id === candidate) continue
    const other = item.geometry
    if (bodiesOverlap(geometry.body, other.body) || leadSegmentsHitBody(geometry.leads, other.body) ||
      leadSegmentsHitBody(other.leads, geometry.body) || leadSegmentsIntersect(geometry.leads, other.leads)) {
      throw Error('Component bodies or leads would intersect.')
    }
  }
}
