import { Matrix4, Vector3, Quaternion } from 'three'
import { MM_TO_WORLD } from '../../../data/partCatalog'
import { breadboardTypeForRevision, getBreadboardTopology } from '../../../electrical/connectivity/BreadboardTopology'
import { getBreadboardGeometrySpec } from '../../../geometry/breadboard/BreadboardGeometrySpec'
import { catalogContactId, nativeContactId } from '../../../electrical/mounting/nativeAssemblyGeometry'
import type { NativeAssembly, NativeAssemblyCopy, NativePhysicalEndpoint } from './nativeDesign'

type Placement = NativeAssembly['placements'][number]
type Jumper = NonNullable<NativeAssembly['jumpers']>[number]
type Link = NonNullable<NativeAssembly['physical_links']>[number]
type Position = Placement['position']
type Contact = Extract<NativePhysicalEndpoint, { kind: 'contact' }>

const contactEndpoint = (value: Jumper['start']): Contact => ({ kind: 'contact', ...value })

export interface NativeSelectionSnapshot {
  placements: Placement[]
  frames: Placement[]
  jumpers: Jumper[]
  physicalLinks: Link[]
}

export function captureNativeSelection(design: NativeAssembly, instanceIds: string[], linkIds: string[]): NativeSelectionSnapshot | undefined {
  const instances = new Set(instanceIds), links = new Set(linkIds)
  const placements = design.placements.filter(item => instances.has(item.id))
  const jumpers = design.jumpers?.filter(item => links.has(item.id)) ?? []
  const physicalLinks = design.physical_links?.filter(item => links.has(item.id)) ?? []
  if (!placements.length && !jumpers.length && !physicalLinks.length) return
  return structuredClone({
    placements, frames: design.placements, jumpers, physicalLinks,
  })
}

function pose(item: Placement) {
  const matrix = item.transform, [x, y, z] = item.position
  return matrix ? new Matrix4().set(matrix[0], matrix[1], matrix[2], x, matrix[3], matrix[4], matrix[5], y,
    matrix[6], matrix[7], matrix[8], z, 0, 0, 0, 1)
    : new Matrix4().compose(new Vector3(x, y, z), new Quaternion(...item.local_pose.rotation_xyzw),
      new Vector3(...item.local_pose.scale))
}
function topology(item: Placement | undefined) {
  if (!item?.board) return
  const type = breadboardTypeForRevision(item.board.id, item.board.revision)
  return type ? getBreadboardTopology(type) : undefined
}

export function nativeSelectionContactPoint(frames: Placement[], endpoint: Contact): Vector3 | undefined {
  const board = frames.find(item => item.id === endpoint.board)
  const record = topology(board)?.contacts.find(row => row.contactId === catalogContactId(endpoint.contact))
  if (board && record) return new Vector3(...record.localPosition).divideScalar(MM_TO_WORLD).applyMatrix4(pose(board))
}

function externalContact(snapshot: NativeSelectionSnapshot) {
  const mapped = new Set(snapshot.placements.map(item => item.id))
  const contacts = [
    ...snapshot.jumpers.flatMap(item => [contactEndpoint(item.start), contactEndpoint(item.end)]),
    ...snapshot.physicalLinks.flatMap(item => [item.start, item.end]).filter(endpoint => endpoint.kind === 'contact'),
  ]
  return contacts.find(endpoint => !mapped.has(endpoint.board))
}

export function nativeSelectionAnchor(snapshot: NativeSelectionSnapshot) {
  const endpoint = externalContact(snapshot)
  return { contact: endpoint, point: endpoint ? nativeSelectionContactPoint(snapshot.frames, endpoint)
    : snapshot.placements[0] && new Vector3(...snapshot.placements[0].position) }
}

export function nativeSelectionPasteOffset(snapshot: NativeSelectionSnapshot, steps: number): Position {
  const endpoint = externalContact(snapshot)
  if (!endpoint) {
    const bounds = snapshot.placements.flatMap(item => {
      if (!item.board) return []
      const type = breadboardTypeForRevision(item.board.id, item.board.revision), transform = pose(item)
      const half = type ? getBreadboardGeometrySpec(type)?.size.map(size => size / MM_TO_WORLD / 2) : undefined
      if (!half) return []
      return [-1, 1].flatMap(x => [-1, 1].map(z => new Vector3(x * half[0], 0, z * half[2]).applyMatrix4(transform).x))
    })
    if (bounds.length) return [(Math.max(...bounds) - Math.min(...bounds) + 2.54) * steps, 0, 0]
    return [10 * steps, 0, 10 * steps]
  }
  const board = snapshot.frames.find(item => item.id === endpoint.board), boardTopology = topology(board)
  if (!board || !boardTopology) throw new Error('The copied layout has no declared board pitch.')
  const transform = pose(board), pitch = boardTopology.pitch / MM_TO_WORLD * steps
  return new Vector3(pitch, 0, 0).applyMatrix4(transform)
    .sub(new Vector3().applyMatrix4(transform)).toArray()
}

function selectContact(design: NativeAssembly, original: Contact, target: Vector3): Contact {
  const choices = design.placements.flatMap(board => {
    const boardTopology = topology(board)
    if (!boardTopology) return []
    const local = target.clone().applyMatrix4(pose(board).invert()).multiplyScalar(MM_TO_WORLD)
    const match = boardTopology.contacts.find(row => local.distanceTo(new Vector3(...row.localPosition)) < 1e-6)
    return match ? [{ kind: 'contact' as const, board: board.id, contact: nativeContactId(match.contactId) }] : []
  })
  const sameBoard = choices.find(item => item.board === original.board)
  if (sameBoard) return sameBoard
  if (choices.length !== 1) throw new Error('Every moved endpoint must land on one declared board contact.')
  return choices[0]
}

function endpointKey(endpoint: NativePhysicalEndpoint) {
  return endpoint.kind === 'port' ? ['port', endpoint.instance, endpoint.port].join(':')
    : ['contact', endpoint.board, endpoint.contact].join(':')
}
function linkKey(start: NativePhysicalEndpoint, end: NativePhysicalEndpoint) {
  return [endpointKey(start), endpointKey(end)].sort().join('|')
}

export function buildNativeSelectionCopy(
  current: NativeAssembly, source: NativeSelectionSnapshot, delta_mm: Position, id: () => string,
): NativeAssemblyCopy {
  if (!delta_mm.every(Number.isFinite)) throw new Error('Choose a finite copy offset.')
  const instances = source.placements.map(row => ({ source: row.id, instance: id() }))
  const mapping = new Map(instances.map(row => [row.source, row.instance]))
  for (const row of source.placements) {
    if (!current.placements.some(item => item.id === row.id)) throw new Error('A copied placement was removed from this assembly.')
    if (row.parent && !mapping.has(row.parent) && !row.annotation) throw new Error('Copy the parent frame with its selected child.')
  }
  const delta = new Vector3(...delta_mm)
  const endpoint = (value: NativePhysicalEndpoint): NativePhysicalEndpoint => {
    if (value.kind === 'port') return { ...value, instance: mapping.get(value.instance) ?? value.instance }
    const board = mapping.get(value.board)
    if (board) return { ...value, board }
    const origin = nativeSelectionContactPoint(source.frames, value)
    if (!origin) throw new Error('A copied endpoint has no declared source contact.')
    return selectContact(current, value, origin.add(delta))
  }
  const links: NativeAssemblyCopy['links'] = source.jumpers.map(row => {
    const { id: _id, start: first, end: last, ...visual } = row
    const start = endpoint(contactEndpoint(first)), end = endpoint(contactEndpoint(last))
    const mappedFrame = (frame: string | undefined) =>
      frame ? mapping.get(frame) ?? (frame === first.board && start.kind === 'contact' ? start.board : frame) : undefined
    const route = {
      ...visual, mode: visual.mode ?? 'auto', color_rgb: visual.color_rgb ?? [66, 133, 244] as [number, number, number],
      frame: mappedFrame(visual.frame),
      points: (visual.points ?? []).map(point => {
        const frame = mappedFrame(point.frame)
        if (point.frame && mapping.has(point.frame)) return { ...point, frame }
        const sourceFrame = source.frames.find(item => item.id === point.frame)
        const targetFrame = current.placements.find(item => item.id === frame)
        const position = new Vector3(...point.position_mm)
        if (sourceFrame) position.applyMatrix4(pose(sourceFrame))
        position.add(delta)
        if (targetFrame) position.applyMatrix4(pose(targetFrame).invert())
        return { position_mm: position.toArray(), frame: targetFrame?.id }
      }),
    }
    return { link: { id: id(), start, end }, route }
  })
  for (const row of source.physicalLinks) {
    links.push({ link: { id: id(), start: endpoint(row.start), end: endpoint(row.end) } })
  }
  const existing = new Set([
    ...(current.jumpers ?? []).map(row => linkKey(contactEndpoint(row.start), contactEndpoint(row.end))),
    ...(current.physical_links ?? []).map(row => linkKey(row.start, row.end)),
  ])
  for (const { link: { start, end } } of links) {
    const key = linkKey(start, end)
    if (endpointKey(start) === endpointKey(end) || existing.has(key)) throw new Error('Those endpoints already have a connection.')
    existing.add(key)
  }
  return { kind: 'copy_assembly_selection', instances, links, delta_mm }
}
