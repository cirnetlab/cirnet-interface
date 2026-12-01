<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { Euler, Matrix4, Quaternion, Vector3, WebGLRenderer } from 'three'
import { observeElementSize } from '../../../composables/workbench/frameTasks'
import { createSceneManager } from '../../../three/scene/SceneManager'
import type { AssemblyEndpoint } from '../../../three/scene/AssemblyScene'
import { ZOOM_STEP } from '../../../config/workbenchViewport'
import { useWorkspaceStore } from '../../../stores/workbench/workspace'
import WorkspaceNavigator from '../chrome/WorkspaceNavigator.vue'
import WireOptions from '../wires/WireOptions.vue'
import WireContextMenu from '../wires/WireContextMenu.vue'
import LabelPropertiesForm from '../../editor/LabelPropertiesForm.vue'
import type { ScreenRect } from '../../../three/selection/ProjectedSelection'
import type { TransformHandle } from '../../../three/selection/ComponentTransformGizmo'
import { getPartDefinition, MM_TO_WORLD, physicalDescriptorForPart, type PartDefinition } from '../../../data/partCatalog'
import { getDefinition } from '../../../data/editorCatalog'
import { normalizeLabelProperties } from '../../../data/labelProperties'
import { breadboardTypeForRevision } from '../../../electrical/connectivity/BreadboardTopology'
import { snapBreadboardPosition } from '../../../geometry/breadboard/breadboardDocking'
import { getBreadboardGeometrySpec } from '../../../geometry/breadboard/BreadboardGeometrySpec'
import { worldToModuleLocal } from '../../../electrical/mounting/modulePose'
import { rotationSnapStep } from '../../../geometry/placement/placementRotation'
import { getMechanicalProfile, planFlexibleFootprint, resolveFlexibleFootprint, rotationMatrix } from '../../../electrical/mounting/flexibleGeometry'
import {
  assertNativeClearance, catalogContactId, nativeFlexiblePlacementGeometry, nativeRigidMount,
  nativeRigidPlacementGeometry, nativeWorldUnits, type PlacementGeometry,
} from '../../../electrical/mounting/nativeAssemblyGeometry'
import type { BenchInstrument, BoardAnnotation, DesignEdit, NativeAssembly, NativeAssemblyPlacement, NativeBoardChoice, NativeJumperRoute, NativePhysicalEndpoint, NativeSchematic } from './nativeDesign'
import { nativeJumperRoute as nativeRoute, readNativeJumperRoute } from './nativeJumperRoutes'
import type { ComponentPose, Point3, WireControlPoint, WireIdentity, WireVisual } from '../../../types/circuit'
import { defaultWireVisual, wireKey } from '../../../wires/presentation/wireVisual'
import { dragWireSegment, insertWireBend, moveWireBend, removeWireBend } from '../../../wires/editing/wireRouteEditing'
import { controlPointWorld, snapWirePoint } from '../../../wires/routing/wireRouting'
import { wireCopyAtContact } from '../../../wires/editing/wireClipboard'
import { solveFeasibleWireRoute } from '../../../wires/editing/wireFeasibility'
import { formatEndpoint, parseEndpoint } from '../../../electrical/connectivity/endpoints'
import type { WireEditPick } from '../../../three/scene/SceneManager'
import { supplyControlMaximum, supplyControlValue, type SupplyControl } from '../../../three/instruments/PowerSupplyModel'
import { toggleModuleSelection, toggleWireSelection } from '../../../editor/selection/selection'

const props = defineProps<{
  design: NativeAssembly
  disabled: boolean
  schematics: { id: string; title: string | null }[]
  library?: { schematic: string; boards: NativeBoardChoice[]; instances: string[] }
  wiringSchematic: string
  drawing?: NativeSchematic
  requestedAssemblyPart?: { type: BenchInstrument | 'LABEL' }
}>()
const emit = defineEmits<{
  edit: [edit: DesignEdit]
  editSchematic: [edit: DesignEdit]
  read: [schematic: string]
  place: [schematic: string, placement: NativeAssemblyPlacement]
  wire: [schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint, route?: NativeJumperRoute, replaceJumper?: string]
}>()
const canvas = ref<HTMLCanvasElement>()
const workspace = useWorkspaceStore()
const selected = ref('')
const group = ref<string[]>([])
const groupWires = ref<WireIdentity[]>([])
const placement = computed(() => props.design.placements.find(item => item.id === selected.value))
const graphicsError = ref('')
const orientation = ref<[number, number, number, number]>([0, 0, 0, 1])
const dragging = ref(false)
const schematic = ref('')
const board = ref('')
const wireStart = ref<NativePhysicalEndpoint>()
const wirePoints = ref<WireControlPoint[]>([])
const selectedWire = ref<WireIdentity>()
const wireEdit = ref<WireEditPick>()
type JumperView = { id: string; wire: WireIdentity; visual: WireVisual }
const jumperViews = ref(new Map<string, JumperView>())
const jumper = computed(() => selectedWire.value && jumperViews.value.get(wireKey(selectedWire.value)))
const wireVisual = computed(() => jumper.value?.visual ?? draftVisual())
const menu = ref<{ x: number; y: number; width: number; height: number }>()
type CopySource = { wire: WireIdentity; visual: WireVisual; boards: ComponentPose[] }
const clipboard = ref<CopySource>()
const copy = ref<{ source: CopySource; replace?: string }>()
const copyError = ref('')
type CopyCandidate = { start: NativePhysicalEndpoint; end: NativePhysicalEndpoint; route: NativeJumperRoute }
let copyCandidate: CopyCandidate | undefined
let copyContextCancelled = false
const component = ref('')
const mountBoard = ref('')
const anchor = ref('')
const secondContact = ref('')
const turns = ref(0)
const placementError = ref('')
const coordinates = ref<[number, number, number]>([0, 0, 0])
const pendingPart = ref<BenchInstrument | 'LABEL'>()
const labelDraft = ref<BoardAnnotation>(normalizeLabelProperties())
const library = computed(() => props.library?.schematic === schematic.value ? props.library : undefined)
const placedBoards = computed(() => props.design.placements.filter(item => item.board))
const selectedBoard = computed(() => placedBoards.value.find(item => item.id === mountBoard.value))
const boardDefinition = computed(() => {
  const reference = selectedBoard.value?.board
  if (!reference) return undefined
  return library.value?.boards.find(entry => entry.board === reference.id &&
    entry.revision === reference.revision && entry.library === reference.library)
})
const contacts = computed(() => boardDefinition.value?.contacts ?? [])
function exactPart(item: NativeAssembly['placements'][number]) {
  const revision = item.component?.revision.match(/^r([1-9]\d*)$/)
  return item.component && revision ? getPartDefinition(item.component.id, Number(revision[1])) : undefined
}
function boardType(item: NativeAssembly['placements'][number]) {
  return item.board && breadboardTypeForRevision(item.board.id, item.board.revision) || undefined
}
function componentType(item: NativeAssembly['placements'][number]) {
  if (item.annotation) return 'LABEL'
  if (item.instrument) return item.instrument
  const component = item.component
  if (component?.library !== 'cirnet-standard') return
  if (component.id === 'CIRNET-DC-SUPPLY') return 'DC_SUPPLY'
  if (getDefinition(component.id)) return component.id
}
const supplySettings = computed(() => {
  const supplies = props.drawing?.instances?.filter(instance =>
    instance.library === 'cirnet-standard' && instance.component === 'CIRNET-DC-SUPPLY') ?? []
  const states = props.drawing?.initial_controls ?? []
  return new Map(supplies.map(instance => [instance.id, {
    voltage: Number(instance.parameters.find(row => row.id === 'voltage' && row.unit === 'volt')?.value ?? 5),
    current_limit_a: Number(instance.requested_current_limit_ampere ?? 0),
    power_on: states.find(row => row.instance === instance.id && row.control === 'state')?.value !== '0',
  }]))
})
const flexiblePackage = computed(() => {
  const part = placement.value && exactPart(placement.value)
  if (!part || part.package.pins.length !== 2) return undefined
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
  return profile ? { part, profile } : undefined
})
let scene: ReturnType<typeof createSceneManager> | undefined
let observer: ReturnType<typeof observeElementSize> | undefined
let framed = false
let contextLost = false
let viewActive = true
type ScreenPoint = { x: number; y: number }
type AssemblyItem = NativeAssembly['placements'][number]
type TranslationHandle = Extract<TransformHandle, 'x' | 'z' | 'xz'>
let drag: {
  pointer: number; item: AssemblyItem; start: ScreenPoint; origin: Vector3
  handle: TranslationHandle | 'rotate-y'; pivot: Vector3; lastAngle?: number; angle: number
  members: AssemblyItem[]
} | undefined
let pan: { pointer: number; start: ScreenPoint; anchor: Vector3; selected: string; moved: boolean } | undefined
let supplyDrag: {
  pointer: number; id: string; instance: string; control: SupplyControl; initial: number | boolean; value: number | boolean
  start: ScreenPoint; last: ScreenPoint; raw: number; axis?: 'x' | 'y'; moved: boolean
} | undefined
const voltageDetents = [3, 3.3, 5, 6, 9, 12, 15]
let area: { pointer: number; start: ScreenPoint; mode: 'zoom' | 'marquee' } | undefined
let wireDrag: {
  pointer: number; route: NonNullable<ReturnType<NonNullable<typeof scene>['wireRoute']>>
  hit: WireEditPick; initial: WireVisual; start: ScreenPoint; next?: WireVisual
} | undefined
const areaRect = ref<ScreenRect>()
const areaStyle = computed(() => {
  const rect = areaRect.value
  return rect && { left: rect.left + 'px', top: rect.top + 'px', width: rect.right - rect.left + 'px', height: rect.bottom - rect.top + 'px' }
})
const zero = new Vector3()

function fit() { cancelArea(); scene?.fitCircuit() }
function zoomIn() { cancelArea(); if (scene) scene.setZoom(scene.zoomPercent() + ZOOM_STEP) }
function zoomOut() { cancelArea(); if (scene) scene.setZoom(scene.zoomPercent() - ZOOM_STEP) }
function focus() { canvas.value?.focus() }
defineExpose({ fit, zoomIn, zoomOut, focus })

function navigate(action: (controller: ReturnType<typeof createSceneManager>) => void) {
  finishDrag()
  cancelArea()
  if (scene) action(scene)
}

function visibilityChanged() {
  const suspended = !viewActive || contextLost || document.hidden
  if (suspended) { finishDrag(); cancelArea() }
  scene?.suspend(suspended)
}
onActivated(() => {
  viewActive = true
  visibilityChanged()
})
onDeactivated(() => {
  viewActive = false
  finishDrag()
  clearWireDraft()
  cancelPartPlacement()
  visibilityChanged()
})
function loseContext(event: Event) {
  event.preventDefault()
  contextLost = true
  graphicsError.value = 'Graphics context interrupted. Waiting for recovery…'
  visibilityChanged()
}
function restoreContext() {
  contextLost = false
  graphicsError.value = ''
  visibilityChanged()
  scene?.requestRender()
}

function render() {
  if (!scene) return
  const placements = props.design.placements.map(item => {
    const part = exactPart(item)
    const type = boardType(item) ?? part?.editorType ?? componentType(item)
    const settings = item.schematic_instance && type === 'DC_SUPPLY' ?
      supplySettings.value.get(item.schematic_instance) ?? { voltage: 0, current_limit_a: 0, power_on: false } : undefined
    const properties = item.annotation ?? settings
    try {
      const support = item.mount && placedBoards.value.find(board => board.id === item.mount!.board)?.board
      const boardType = support && breadboardTypeForRevision(support.id, support.revision)
      const rigid = boardType && item.mount?.mode === 'rigid' ? {
        boardType, contacts: item.mount.contacts.map(binding => ({
          pinId: binding.terminal, contactId: catalogContactId(binding.contact),
        })),
      } : undefined
      return { ...item, type, part, properties, rigid, flexible: part ? flexiblePlacement(item, part) : undefined }
    } catch (error) {
      graphicsError.value = error instanceof Error ? error.message : 'The flexible placement cannot be rendered.'
      return { ...item, type }
    }
  })
  scene.showAssemblyPlacements(placements, group.value.length ? group.value : [selected.value])
  scene.setAssemblyGizmo(placement.value?.movable && workspace.tool !== 'wire' && !props.disabled ? selected.value : undefined)
  const endpoints = new Map<string, AssemblyEndpoint>()
  const addEndpoint = (endpoint: AssemblyEndpoint) => {
    const key = endpointKey(endpoint)
    endpoints.set(key, endpoint)
    return key
  }
  const contact = ({ board, contact }: { board: string; contact: string }) =>
    addEndpoint({ kind: 'contact', instance: board, contact: catalogContactId(contact) })
  const renderedJumpers = new Map<string, JumperView>()
  const wires = (props.design.jumpers ?? []).map(jumper => {
    const visual = readNativeJumperRoute(jumper)
    const wire = { source: contact(jumper.start), destination: contact(jumper.end), metadata: { wireVisual: visual } }
    renderedJumpers.set(wireKey(wire), { id: jumper.id, wire, visual })
    return wire
  })
  for (const link of props.design.physical_links ?? []) {
    wires.push({
      source: link.start.kind === 'contact' ? contact(link.start) : addEndpoint(link.start),
      destination: link.end.kind === 'contact' ? contact(link.end) : addEndpoint(link.end),
      metadata: { wireVisual: defaultWireVisual() },
    })
  }
  jumperViews.value = renderedJumpers
  scene.syncAssemblyWires(endpoints, wires)
  if (selectedWire.value && !jumper.value) selectedWire.value = undefined
  scene.highlightAssemblyWires(selectedWire.value, groupWires.value)
}

function endpointKey(endpoint: AssemblyEndpoint) { return JSON.stringify(endpoint) }
function visualEndpoint(endpoint: NativePhysicalEndpoint) {
  return endpoint.kind === 'port' ? endpoint : { kind: 'contact' as const, instance: endpoint.board, contact: catalogContactId(endpoint.contact) }
}
function draftVisual(): WireVisual {
  return { ...defaultWireVisual(), routeMode: workspace.wireRouteMode, color: workspace.wireColor,
    frameModuleId: wireStart.value?.kind === 'contact' ? wireStart.value.board : undefined, controlPoints: wirePoints.value }
}
function clearWireDraft(cancelClipboard = true) {
  wireStart.value = undefined
  wirePoints.value = []
  scene?.clearWireDrawing()
  scene?.setWireDrawingActive(false)
  if (cancelClipboard) cancelCopy()
}
function editRoute(visual: WireVisual) {
  const current = jumper.value
  if (!current || props.disabled || !scene) return
  const peers = [...jumperViews.value.values()].map(item => ({ ...item.wire, metadata: { wireVisual: item.visual } }))
  if (!solveFeasibleWireRoute(current.wire, visual, peers, scene.wireContext)) {
    placementError.value = 'This wire route has insufficient bend or insulation clearance.'
    return
  }
  placementError.value = ''
  emit('edit', { kind: 'edit_jumper_route', jumper: current.id, route: nativeRoute(visual) })
}
function stackMove(action: 'up' | 'down' | 'top') {
  const current = jumper.value
  if (!scene || !current) return
  const keys = new Set([wireKey(current.wire), ...scene.wireOrderPeers(current.wire, true).map(wireKey)])
  const neighbors = new Set(scene.wireOrderPeers(current.wire).map(wireKey))
  const stack = [...jumperViews.value.values()].filter(item => keys.has(wireKey(item.wire)))
    .sort((a, b) => (a.visual.layer ?? 0) - (b.visual.layer ?? 0))
  const index = stack.findIndex(item => item.id === current.id)
  const candidates = stack.flatMap((peer, position) => neighbors.has(wireKey(peer.wire)) ? [position] : [])
  const target = action === 'down' ? candidates.filter(position => position < index).at(-1) :
    action === 'up' ? candidates.find(position => position > index) : candidates.at(-1)
  if (target === undefined || target === index || action === 'top' && target < index) return
  stack.splice(index, 1)
  stack.splice(target, 0, current)
  return stack
}
function editStack(action: 'up' | 'down' | 'top') {
  const stack = stackMove(action), current = jumper.value
  if (!stack || !current || !scene || props.disabled) return
  const layers = new Map(stack.map((item, layer) => [item.id, layer]))
  const connections = [...jumperViews.value.values()].map(item => ({ ...item.wire,
    metadata: { wireVisual: { ...item.visual, layer: layers.get(item.id) ?? item.visual.layer } },
  }))
  if (!solveFeasibleWireRoute(current.wire, { ...current.visual, layer: layers.get(current.id) }, connections, scene.wireContext)) {
    placementError.value = 'This wire order has insufficient bend or insulation clearance.'
    return
  }
  placementError.value = ''
  emit('edit', { kind: 'reorder_jumpers', jumpers: stack.map(item => item.id) })
}

function nativeContact(endpoint: Extract<AssemblyEndpoint, { kind: 'contact' }>): NativePhysicalEndpoint {
  return { kind: 'contact', board: endpoint.instance, contact: endpoint.contact.replace(/[_:]/g, character => character === ':' ? '_c' : '_u') }
}
function contactId(endpoint: Extract<AssemblyEndpoint, { kind: 'contact' }>) {
  return formatEndpoint({ kind: 'contact', moduleId: endpoint.instance, contactId: endpoint.contact })
}
function canvasEndpoint(value: string): Extract<AssemblyEndpoint, { kind: 'contact' }> | undefined {
  const endpoint = parseEndpoint(value)
  if (endpoint?.kind === 'contact') return { kind: 'contact', instance: endpoint.moduleId, contact: endpoint.contactId }
}
function keepWireCopy() {
  if (!jumper.value) return
  const source = props.design.jumpers?.find(item => item.id === jumper.value?.id)
  if (!source) return
  const endpoint = (contact: { board: string; contact: string }) =>
    contactId({ kind: 'contact', instance: contact.board, contact: catalogContactId(contact.contact) })
  clipboard.value = {
    wire: { source: endpoint(source.start), destination: endpoint(source.end) },
    visual: jumper.value.visual, boards: dockingBoards(),
  }
}
function startCopy(replace?: string) {
  if (!clipboard.value || !props.wiringSchematic || props.disabled) return
  copy.value = { source: clipboard.value, replace }
  copyError.value = ''
  scene?.setWireDrawingActive(true)
  focus()
}
function cancelCopy() {
  if (!copy.value) return
  copy.value = undefined
  copyCandidate = undefined
  copyError.value = ''
  scene?.clearWireDuplicate()
  scene?.setWireDrawingActive(false)
}
function previewCopy(point: ScreenPoint) {
  if (!scene || !copy.value) return
  const endpoint = scene.pickAssemblyEndpoint(point.x, point.y)
  copyCandidate = undefined
  if (endpoint?.kind !== 'contact') { scene.clearWireDuplicate(); return }
  const { source, replace } = copy.value
  try {
    const derived = wireCopyAtContact(dockingBoards(), source.wire, source.visual, contactId(endpoint), source.boards)
    const start = canvasEndpoint(derived.wire.source), end = canvasEndpoint(derived.wire.destination)
    if (!start || !end) throw Error('The copied route needs two board contacts.')
    const wire = { source: endpointKey(start), destination: endpointKey(end) }
    scene.registerAssemblyEndpoint(wire.source, start)
    scene.registerAssemblyEndpoint(wire.destination, end)
    const peers = [...jumperViews.value.values()].filter(peer => peer.id !== replace)
    if (peers.some(peer => wireKey(peer.wire) === wireKey(wire) ||
      peer.wire.source === wire.destination && peer.wire.destination === wire.source)) throw Error('Those endpoints already have a jumper.')
    const connections = peers.map(peer => ({ ...peer.wire, metadata: { wireVisual: peer.visual } }))
    const route = solveFeasibleWireRoute(wire, derived.visual, connections, scene.wireContext)
    scene.previewWireDuplicate(wire, derived.visual, !!route)
    if (!route) { copyError.value = 'The copied jumper would intersect another route.'; return }
    copyError.value = ''
    copyCandidate = { start: nativeContact(start), end: nativeContact(end), route: nativeRoute(derived.visual) }
  } catch (failure) {
    scene.clearWireDuplicate()
    copyError.value = failure instanceof Error ? failure.message : 'Choose valid board contacts.'
  }
}
function openWireMenu(event: MouseEvent) {
  if (copyContextCancelled) { copyContextCancelled = false; event.preventDefault(); return }
  if (copy.value || wireStart.value) { event.preventDefault(); return }
  if (props.disabled || workspace.tool !== 'select' || !canvas.value) return
  const bounds = canvas.value.getBoundingClientRect()
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top
  const hit = scene?.pick(x, y)
  if (hit?.kind === 'wire' && jumperViews.value.has(wireKey(hit))) {
    selectSingle('')
    selectedWire.value = { source: hit.source, destination: hit.destination }
  } else selectedWire.value = undefined
  if (!jumper.value && !clipboard.value) return
  event.preventDefault()
  menu.value = { x, y, width: bounds.width, height: bounds.height }
}
function wireMenuAction(action: 'delete' | 'duplicate' | 'paste' | 'move') {
  const selected = jumper.value
  menu.value = undefined
  if (action === 'delete' && selected) {
    emit('edit', { kind: 'remove_physical_link', link: selected.id })
    focus()
    return
  }
  if (action !== 'paste') keepWireCopy()
  startCopy(action === 'move' ? selected?.id : undefined)
}

function flexiblePlacement(item: NativeAssembly['placements'][number], part: PartDefinition) {
  if (item.mount?.mode !== 'flexible' || !item.mount.leads || !item.profile) return
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
  if (!profile || item.profile.id !== part.id + '.' + profile.id || item.profile.revision !== 'r' + profile.revision) return
  const board = props.design.placements.find(candidate => candidate.id === item.mount?.board)?.board
  const boardType = board && breadboardTypeForRevision(board.id, board.revision)
  if (!boardType) return
  const { local_pose } = item
  const contacts = item.mount.contacts.map(binding => ({
    pinId: binding.terminal, contactId: catalogContactId(binding.contact),
  }))
  const first = contacts.find(binding => binding.pinId === part.package.pins[0]?.id)
  const second = contacts.find(binding => binding.pinId === part.package.pins[1]?.id)
  if (!first || !second) return
  const leads = item.mount.leads.map(lead => ({
    pinId: lead.terminal, controlPoints: lead.control_points_mm.map(nativeWorldUnits),
  }))
  const angles = new Euler().setFromQuaternion(new Quaternion(...local_pose.rotation_xyzw), 'YXZ')
  const degrees = 180 / Math.PI
  const pose = { position: nativeWorldUnits(local_pose.translation_mm),
    rotation: { x: angles.x * degrees, y: angles.y * degrees, z: angles.z * degrees } }
  const { template } = planFlexibleFootprint(part, profile, boardType, first.contactId, second.contactId)
  return { part, geometry: resolveFlexibleFootprint(part, profile, boardType, contacts, leads, pose, true, template) }
}

function checkClearance(instance: string, geometry: PlacementGeometry, board?: string, candidateContacts: readonly string[] = [], moving: readonly string[] = []) {
  const existing = props.design.placements.filter(item => item.id !== instance && !moving.includes(item.id))
  if (board && existing.some(item => item.mount?.board === board &&
    item.mount.contacts.some(binding => candidateContacts.includes(binding.contact)))) {
    throw Error('A physical hole is already occupied.')
  }
  const obstacles = existing.flatMap(item => {
    if (!item.physical || item.board) return []
    const part = exactPart(item)
    if (!part) throw Error(`The exact physical package for ${item.name} is unavailable.`)
    const support = item.mount && placedBoards.value.find(board => board.id === item.mount!.board) || undefined
    if (item.mount?.mode === 'flexible') {
      const resolved = flexiblePlacement(item, part)
      if (!resolved || !support) throw Error(`The exact flexible geometry for ${item.name} is unavailable.`)
      return [{ id: item.id, geometry: nativeFlexiblePlacementGeometry(part, resolved.geometry, support) }]
    }
    return [{ id: item.id, geometry: nativeRigidPlacementGeometry(part, item, support) }]
  })
  assertNativeClearance(instance, geometry, obstacles)
}

onMounted(() => {
  if (!canvas.value) return
  try {
    const renderer = new WebGLRenderer({ canvas: canvas.value, antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    scene = createSceneManager({
      renderer, canvas: canvas.value,
      onNavigationChange: ({ zoom, minZoom, maxZoom }) => workspace.setReportedZoom(zoom, minZoom, maxZoom),
      onRender: () => {
        const next = scene?.cameraQuaternion()
        if (next && next.some((coordinate, axis) => coordinate !== orientation.value[axis])) orientation.value = next
      },
    })
    render()
    observer = observeElementSize(canvas.value, (width, height) => {
      scene?.resize(width, height)
      if (!framed && width && height) framed = scene?.fitCircuit() ?? false
    })
    document.addEventListener('visibilitychange', visibilityChanged)
    visibilityChanged()
  } catch {
    graphicsError.value = 'The 3D viewport requires WebGL. Use the placement list to select an instance.'
  }
})
watch(() => props.design, () => {
  finishDrag()
  cancelPartPlacement()
  clearWireDraft(false)
  copyCandidate = undefined
  scene?.clearWireDuplicate()
  if (copy.value) scene?.setWireDrawingActive(true)
  wireEdit.value = undefined
  if (selected.value && !placement.value) selected.value = ''
  group.value = group.value.filter(id => props.design.placements.some(item => item.id === id))
  groupWires.value = groupWires.value.filter(wire => jumperViews.value.has(wireKey(wire)))
})
watch(() => props.disabled, disabled => { if (disabled) { finishDrag(); cancelArea() } })
watch([() => props.design, () => props.disabled, () => workspace.tool, supplySettings, selected, group, groupWires, selectedWire], render)
watch([() => workspace.zoomAreaActive, () => workspace.marqueeActive], ([zoom, marquee]) => {
  if (!zoom && !marquee) finishArea()
  if (marquee) { selected.value = ''; group.value = []; groupWires.value = []; selectedWire.value = undefined }
})
watch(() => props.requestedAssemblyPart, request => {
  if (request) { labelDraft.value = normalizeLabelProperties(); pendingPart.value = request.type }
}, { immediate: true })
watch(() => workspace.tool, () => {
  finishDrag()
  cancelPartPlacement()
  clearWireDraft()
  selectedWire.value = undefined
  wireEdit.value = undefined
})
watch([selected, mountBoard, anchor, secondContact], () => { placementError.value = '' })
onUnmounted(() => {
  finishDrag()
  cancelArea()
  observer?.disconnect()
  document.removeEventListener('visibilitychange', visibilityChanged)
  scene?.dispose()
})

function viewportPoint(event: PointerEvent): ScreenPoint | undefined {
  const bounds = canvas.value?.getBoundingClientRect()
  if (bounds) return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}
function beginDrag(event: PointerEvent) {
  if (!scene || props.disabled || drag || supplyDrag || pan || wireDrag) return
  const point = viewportPoint(event)
  if (!point) return
  if (pendingPart.value && (event.button === 0 || event.button === 2)) {
    if (event.button === 2 || placePendingPart(pendingPart.value, point)) cancelPartPlacement()
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (copy.value) {
    event.preventDefault()
    event.stopPropagation()
    if (event.button === 2) { copyContextCancelled = true; cancelCopy() }
    else if (event.button === 0) {
      previewCopy(point)
      if (copyCandidate) {
        const { start, end, route } = copyCandidate
        const replace = copy.value.replace
        if (replace) cancelCopy()
        emit('wire', props.wiringSchematic, start, end, route, replace)
      }
    }
    return
  }
  if (workspace.marqueeActive || workspace.zoomAreaActive) {
    if (event.button === 2) { cancelArea(); return }
    if (event.button !== 0 || area) return
    event.preventDefault()
    event.stopPropagation()
    area = { pointer: event.pointerId, start: point, mode: workspace.marqueeActive ? 'marquee' : 'zoom' }
    areaRect.value = { left: point.x, top: point.y, right: point.x, bottom: point.y }
    scene.lockPointer(true)
    canvas.value?.setPointerCapture(event.pointerId)
    return
  }
  if (event.button === 2 && wireStart.value?.kind === 'contact') {
    updateWireDrawing(point, event.altKey, true)
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.button !== 0 || event.altKey) return
  if (workspace.tool === 'select' && beginSupplyControl(event, point)) return
  if (workspace.tool === 'wire') {
    const endpoint = scene.pickAssemblyEndpoint(point.x, point.y)
    if (!endpoint || !props.wiringSchematic) return
    const native: NativePhysicalEndpoint = endpoint.kind === 'contact'
      ? nativeContact(endpoint)
      : endpoint
    const start = wireStart.value
    if (!start) {
      wireStart.value = native
      const visual = visualEndpoint(native)
      scene.registerAssemblyEndpoint(endpointKey(visual), visual)
      scene.setWireDrawingActive(native.kind === 'contact')
    }
    else if (JSON.stringify(start) !== JSON.stringify(native)) {
      const route = start.kind === 'contact' && native.kind === 'contact' ? nativeRoute(draftVisual()) : undefined
      clearWireDraft()
      emit('wire', props.wiringSchematic, start, native, route)
    }
    return
  }
  if (beginWireEdit(event, point)) return
  const transform = scene.pickGizmo(point.x, point.y)
  if (transform && transform.id === placement.value?.id && placement.value.movable) {
    if (transform.handle === 'delete') emit('edit', { kind: 'remove_assembly_instance', instance: transform.id })
    else startTransform(event, point, placement.value, transform.handle, scene.gizmoOrigin() ?? transform.point)
    event.preventDefault()
    return
  }
  const hit = scene.pickAssemblyPlacement(point.x, point.y)
  const item = props.design.placements.find(placement => placement.id === hit)
  if (workspace.tool === 'select' && item && (event.ctrlKey || event.metaKey)) {
    const wires = groupWires.value.length ? groupWires.value : selectedWire.value ? [selectedWire.value] : []
    const next = toggleModuleSelection({ moduleIds: group.value.length ? group.value : [selected.value], wires }, item.id)
    group.value = next.moduleIds
    groupWires.value = next.wires
    selected.value = group.value.length === 1 && !groupWires.value.length ? group.value[0] : ''
    selectedWire.value = groupWires.value.length === 1 && !group.value.length ? groupWires.value[0] : undefined
    return
  }
  if (workspace.tool === 'select') {
    const anchor = scene.groundPoint(point.x, point.y)
    if (!anchor) { selectSingle(item?.id ?? ''); return }
    pan = { pointer: event.pointerId, start: point, anchor, selected: item?.id ?? '', moved: false }
    scene.lockPointer(true)
    canvas.value?.setPointerCapture(event.pointerId)
    return
  }
  if (!item) return
  const members = group.value.includes(item.id) ? props.design.placements.filter(candidate =>
    group.value.includes(candidate.id) && candidate.movable) : []
  if (workspace.tool === 'move' && group.value.includes(item.id) && group.value.length > 1 && members.length !== group.value.length) {
    placementError.value = 'Select free assembly placements to move together.'
    return
  }
  if (members.length < 2) selectSingle(item.id)
  if (workspace.tool === 'rotate') {
    rotate(item, 1)
    return
  }
  if (!item.movable && !item.releasable) return
  startTransform(event, point, item, 'xz', undefined, members.length >= 2 ? members : [item])
}
function instrumentLocation(point: ScreenPoint) {
  const position = scene?.groundPoint(point.x, point.y)
  if (position && workspace.snap) {
    position.x = Math.round(position.x * 2) / 2
    position.z = Math.round(position.z * 2) / 2
  }
  return position
}
function placeInstrument(instrument: BenchInstrument, point: ScreenPoint) {
  const position = instrumentLocation(point)
  if (!position || props.disabled) return false
  emit('edit', { kind: 'place_bench_instrument', instrument,
    instance: 'bench-' + crypto.randomUUID(), translation_mm: millimeters(position) })
  return true
}
function placePendingPart(type: BenchInstrument | 'LABEL', point: ScreenPoint) {
  if (type !== 'LABEL') return placeInstrument(type, point)
  const target = scene?.labelPlacementPoint(point.x, point.y)
  const board = target && dockingBoards().find(item => item.id === target.boardId)
  if (!target || !board || props.disabled) return false
  emit('edit', { kind: 'place_board_annotation', instance: 'note-' + crypto.randomUUID(), board: board.id,
    translation_mm: millimeters(worldToModuleLocal(target.position, board)), properties: labelDraft.value })
  return true
}
function saveLabel(properties: Record<string, unknown>) {
  const normalized = normalizeLabelProperties(properties)
  if (pendingPart.value === 'LABEL') labelDraft.value = normalized
  else if (placement.value?.annotation && !props.disabled) {
    emit('edit', { kind: 'set_board_annotation', instance: placement.value.id, properties: normalized })
  }
}
function cancelPartPlacement() {
  if (!pendingPart.value) return
  pendingPart.value = undefined
  scene?.setGhost(null)
}
function dropAssemblyPart(event: DragEvent) {
  const type = event.dataTransfer?.getData('application/x-cirnet-component')
  if (type !== 'OSCILLOSCOPE' && type !== 'GENERATOR' && type !== 'LABEL') return
  const bounds = canvas.value?.getBoundingClientRect()
  if (bounds) placePendingPart(type, { x: event.clientX - bounds.left, y: event.clientY - bounds.top })
  cancelPartPlacement()
}
function selectSingle(id: string) {
  group.value = []
  groupWires.value = []
  selected.value = id
  if (id) selectedWire.value = undefined
}
function updateWireDrawing(point: ScreenPoint, bypassSnap: boolean, addCorner = false) {
  const start = wireStart.value
  if (!scene || start?.kind !== 'contact') return
  const visual = draftVisual()
  const position = scene.wireRoutingPoint(point.x, point.y, start.board, visual)
  if (!position) return
  const source = endpointKey(visualEndpoint(start))
  const anchor = wireAnchor(position, start.board, bypassSnap)
  if (addCorner && anchor) {
    const previous = wirePoints.value.at(-1)
    const atCorner = previous && JSON.stringify(previous) === JSON.stringify(anchor)
    wirePoints.value = atCorner ? wirePoints.value.slice(0, -1) : [...wirePoints.value, anchor]
  }
  scene.previewWireDrawing({ source, destination: '' }, draftVisual(), position)
}
function wireAnchor(position: Point3, frame: string | null | undefined, bypassSnap: boolean) {
  if (!scene) return
  return snapWirePoint(position, frame ? scene.wireContext.modulePose(frame) : null, workspace.snap, bypassSnap)
}
function beginWireEdit(event: PointerEvent, point: ScreenPoint) {
  if (!scene || workspace.tool !== 'select') return false
  const hit = scene.pick(point.x, point.y)
  const activeWire = selectedWire.value
  const edit = activeWire && scene.pickWireEdit(point.x, point.y, activeWire)
  const wire = edit?.wire ?? (hit?.kind === 'wire' ? hit : undefined)
  const entry = wire && jumperViews.value.get(wireKey(wire))
  if (!wire || !entry) {
    if (!(event.ctrlKey || event.metaKey)) selectedWire.value = undefined
    wireEdit.value = undefined
    return false
  }
  if (event.ctrlKey || event.metaKey) {
    const next = toggleWireSelection({ moduleIds: group.value.length ? group.value : [selected.value],
      wires: groupWires.value.length ? groupWires.value : selectedWire.value ? [selectedWire.value] : [] }, wire)
    group.value = next.moduleIds
    groupWires.value = next.wires
    selected.value = group.value.length === 1 && !groupWires.value.length ? group.value[0] : ''
    selectedWire.value = groupWires.value.length === 1 && !group.value.length ? groupWires.value[0] : undefined
    return true
  }
  selectedWire.value = { source: wire.source, destination: wire.destination }
  selectSingle('')
  const route = scene.wireRoute(wire)
  if (edit && route) {
    wireEdit.value = edit
    wireDrag = { pointer: event.pointerId, route, hit: edit, initial: entry.visual, start: point }
    scene.lockPointer(true)
    canvas.value?.setPointerCapture(event.pointerId)
  } else wireEdit.value = undefined
  event.preventDefault()
  return true
}
function previewWireEdit(event: PointerEvent) {
  const point = viewportPoint(event), gesture = wireDrag
  if (!scene || !gesture || gesture.pointer !== event.pointerId || !point) return
  if (!gesture.next && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 4) return
  const { route, hit, initial } = gesture
  const base = hit.basePoint ?? hit.point
  const position = scene.wireRoutingPoint(point.x, point.y, route.frameModuleId, initial, hit.point.y)
  if (!position) return
  const offset = hit.point.clone().sub(base)
  const world = { x: position.x - offset.x, y: position.y - offset.y, z: position.z - offset.z }
  if (hit.kind === 'bend') {
    const previous = initial.controlPoints[hit.index]
    const anchor = wireAnchor(world, previous?.space === 'module' ? previous.moduleId : null, event.altKey)
    if (anchor && previous) {
      anchor.position.y = previous.position.y
      gesture.next = moveWireBend(initial, hit.index, anchor)
    }
  } else {
    const anchor = wireAnchor(world, route.frameModuleId, event.altKey)
    const snapped = anchor && controlPointWorld(anchor, scene.wireContext)
    if (snapped) gesture.next = dragWireSegment(initial, route, hit.index,
      { x: snapped.x - base.x, y: 0, z: snapped.z - base.z }, scene.wireContext)
  }
  if (gesture.next) scene.previewWireVisual(hit.wire, gesture.next)
}
function finishWireEdit(event?: PointerEvent) {
  if (!wireDrag || (event && wireDrag.pointer !== event.pointerId)) return
  const { pointer, hit, next } = wireDrag
  wireDrag = undefined
  scene?.previewWireVisual(hit.wire, null)
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (event?.type === 'pointerup' && next) editRoute(next)
}
function addBend(event?: MouseEvent) {
  const wire = selectedWire.value
  if (!scene || !wire || !jumper.value || props.disabled) return
  const rect = canvas.value?.getBoundingClientRect()
  const hit = event && rect ? scene.pickWireEdit(event.clientX - rect.left, event.clientY - rect.top, wire) : wireEdit.value
  const route = scene.wireRoute(wire)
  if (hit?.kind !== 'segment' || !route) return
  const anchor = wireAnchor(hit.basePoint ?? hit.point, route.frameModuleId, !!event?.altKey)
  if (anchor) editRoute(insertWireBend(jumper.value.visual, route, hit.index, anchor))
}
function removeBend() {
  if (jumper.value && wireEdit.value?.kind === 'bend') editRoute(removeWireBend(jumper.value.visual, wireEdit.value.index))
}
function startTransform(event: PointerEvent, point: ScreenPoint, item: AssemblyItem, handle: TranslationHandle | 'rotate-y', pivot?: Vector3, members = [item]) {
  if (!scene) return
  const origin = new Vector3(...item.position).multiplyScalar(MM_TO_WORLD)
  const center = pivot ?? origin
  const projected = scene.project(center)
  drag = {
    pointer: event.pointerId, item, start: point, origin, handle, pivot: center, angle: 0, members,
    lastAngle: Math.atan2(point.y - projected.y, point.x - projected.x),
  }
  if (pivot) scene.activateGizmo(handle)
  scene.lockPointer(true)
  canvas.value?.setPointerCapture(event.pointerId)
}
function beginSupplyControl(event: PointerEvent, point: ScreenPoint) {
  const hit = scene?.pickAssemblySupplyControl(point.x, point.y)
  const item = hit && props.design.placements.find(placement => placement.id === hit.id)
  const instance = item?.schematic_instance
  const settings = instance && supplySettings.value.get(instance)
  if (!hit || !instance || !settings) return false
  const initial = supplyControlValue(settings, hit.control, 'DC_SUPPLY')
  supplyDrag = {
    ...hit, instance, initial, value: initial, start: point, last: point, pointer: event.pointerId,
    raw: typeof initial === 'number' ? initial : 0, moved: false,
  }
  event.preventDefault()
  event.stopPropagation()
  scene?.lockPointer(true)
  canvas.value?.setPointerCapture(event.pointerId)
  return true
}
function previewSupplyDrag(event: PointerEvent) {
  const gesture = supplyDrag
  const point = viewportPoint(event)
  if (!gesture || gesture.pointer !== event.pointerId || !point) return
  const dx = point.x - gesture.start.x, dy = point.y - gesture.start.y
  if (!gesture.moved && Math.hypot(dx, dy) < (gesture.control === 'power_on' ? 4 : 1)) return
  gesture.moved = true
  if (gesture.control === 'power_on') return
  gesture.axis ??= Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
  const delta = gesture.axis === 'x' ? point.x - gesture.last.x : gesture.last.y - point.y
  gesture.last = point
  if (!delta) return
  const maximum = supplyControlMaximum(gesture.control)
  const rate = (gesture.control === 'voltage_v' ? 0.05 : 0.02) * (event.shiftKey ? 0.2 : 1)
  gesture.raw = Math.max(0, Math.min(maximum, gesture.raw + delta * rate))
  const detent = gesture.control === 'voltage_v' && !event.shiftKey
    ? voltageDetents.find(value => Math.abs(value - gesture.raw) <= 0.06) : undefined
  gesture.value = detent ?? Math.round(gesture.raw * 100) / 100
  scene?.previewAssemblySupplyControl(gesture.id, gesture.control, gesture.value)
}
function finishSupplyDrag(event?: PointerEvent) {
  const gesture = supplyDrag
  if (!gesture || (event && gesture.pointer !== event.pointerId)) return
  const { id, control, initial, pointer, instance, moved, value } = gesture
  supplyDrag = undefined
  scene?.previewAssemblySupplyControl(id, control, initial)
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (event?.type !== 'pointerup' || props.disabled) return
  if (control === 'power_on') {
    const point = viewportPoint(event), hit = point && scene?.pickAssemblySupplyControl(point.x, point.y)
    if (!moved && hit?.id === id && hit.control === control) {
      emit('editSchematic', { kind: 'set_initial_control', instance, control: 'state', value: initial ? '0' : '1' })
    }
  } else if (moved && initial !== value) {
    emit('editSchematic', control === 'voltage_v'
      ? { kind: 'set_component_parameter', instance, parameter: 'voltage', unit: 'volt', value: String(value) }
      : { kind: 'set_requested_current_limit', instance, ampere: String(value) })
  }
}
function translation(event: PointerEvent) {
  if (!drag || drag.pointer !== event.pointerId || drag.handle === 'rotate-y') return
  const point = viewportPoint(event)
  if (!point || Math.hypot(point.x - drag.start.x, point.y - drag.start.y) <= 4) return
  const delta = scene?.transformTranslation(drag.pivot, drag.start, point, drag.handle)
  if (!delta || event.altKey || !workspace.snap) return delta
  const target = drag.origin.clone().add(delta)
  const base = { x: Math.round(target.x * 2) / 2, z: Math.round(target.z * 2) / 2 }
  const type = boardType(drag.item)
  const snapped = type && drag.handle === 'xz' ? snapBreadboardPosition(target, base, dockingBoards(), type,
    drag.item.id, drag.origin.y, placementYaw(drag.item)) : base
  return new Vector3(drag.handle === 'z' ? 0 : snapped.x - drag.origin.x,
    0, drag.handle === 'x' ? 0 : snapped.z - drag.origin.z)
}
function placementYaw(item: NativeAssembly['placements'][number]) {
  const orientation = new Quaternion(...item.local_pose.rotation_xyzw)
  return new Euler().setFromQuaternion(orientation, 'YXZ').y * 180 / Math.PI
}
function dockingBoards(): ComponentPose[] {
  return placedBoards.value.flatMap(item => {
    const type = boardType(item)
    return type ? [{ id: item.id, type, position: nativeWorldUnits(item.position), rotation: placementYaw(item) }] : []
  })
}
function previewDrag(event: PointerEvent) {
  if (supplyDrag) { previewSupplyDrag(event); return }
  if (area) { updateArea(event); return }
  if (wireDrag) { previewWireEdit(event); return }
  const point = viewportPoint(event)
  const pending = pendingPart.value
  if (point && pending && !props.disabled) {
    if (pending === 'LABEL') {
      const target = scene?.labelPlacementPoint(point.x, point.y)
      if (target) scene?.setGhost(pending, target.position, target.rotation, labelDraft.value)
      else scene?.setGhost(null)
    } else {
      const position = instrumentLocation(point)
      if (position) scene?.setGhost(pending, position)
    }
    return
  }
  if (copy.value && point && !props.disabled) { previewCopy(point); return }
  if (wireStart.value && point) { updateWireDrawing(point, event.altKey); return }
  if (pan) {
    if (!point || event.pointerId !== pan.pointer) return
    if (Math.hypot(point.x - pan.start.x, point.y - pan.start.y) >= 4) pan.moved = true
    if (pan.moved) scene?.panGrab(pan.anchor, point.x, point.y)
    return
  }
  if (!drag) {
    if (point && selectedWire.value) scene?.hoverWireEdit(scene.pickWireEdit(point.x, point.y, selectedWire.value))
    else if (point) scene?.hoverGizmo(point.x, point.y)
    return
  }
  if (drag.pointer !== event.pointerId || !point) return
  if (drag.handle === 'rotate-y') {
    const center = scene?.project(drag.pivot)
    if (!center || Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 4 && !dragging.value) return
    const x = point.x - center.x, y = point.y - center.y
    if (Math.hypot(x, y) < 1 || drag.lastAngle === undefined) return
    const angle = Math.atan2(y, x)
    const delta = angle - drag.lastAngle
    drag.angle -= Math.atan2(Math.sin(delta), Math.cos(delta))
    drag.lastAngle = angle
    dragging.value = true
    scene?.setGizmoRotation(drag.angle)
    scene?.previewAssemblyRotation(drag.item.id, drag.angle)
    return
  }
  const delta = translation(event)
  dragging.value = !!delta
  previewMembers(drag.members, delta ?? zero)
}
function previewMembers(members: AssemblyItem[], delta: Vector3) {
  for (const item of members) scene?.previewAssemblyTranslation(item.id,
    new Vector3(...item.position).multiplyScalar(MM_TO_WORLD), delta)
}
function finishDrag(event?: PointerEvent) {
  if (supplyDrag) { finishSupplyDrag(event); return }
  if (wireDrag) { finishWireEdit(event); return }
  if (area) { finishArea(event); return }
  if (pan) {
    if (event && pan.pointer !== event.pointerId) return
    const { pointer, selected: hit, moved } = pan
    pan = undefined
    scene?.lockPointer(false)
    if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
    if (event?.type === 'pointerup' && !moved) selectSingle(hit)
    return
  }
  if (!drag || (event && event.pointerId !== drag.pointer)) return
  const { item, pointer, handle, angle, members } = drag
  const commit = event?.type === 'pointerup' && !props.disabled
  const delta = commit ? translation(event) : undefined
  drag = undefined
  dragging.value = false
  scene?.activateGizmo(null)
  if (handle === 'rotate-y') scene?.previewAssemblyRotation(item.id, 0)
  else previewMembers(members, zero)
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (commit && handle === 'rotate-y' && angle) {
    const step = rotationSnapStep(boardType(item) ?? exactPart(item)?.editorType)
    const degrees = angle * 180 / Math.PI
    const snapped = workspace.snap ? Math.round(degrees / step) * step : Math.round(degrees * 100) / 100
    commitRotation(item, snapped)
  } else if (delta) {
    if (members.length > 1) moveGroup(members, millimeters(delta))
    else if (item.releasable) releaseMount(item, millimeters(delta))
    else translate(item, millimeters(delta))
  }
}
function updateArea(event: PointerEvent) {
  if (!area || area.pointer !== event.pointerId) return
  const point = viewportPoint(event)
  if (!point) return
  const start = area.start
  areaRect.value = {
    left: Math.min(start.x, point.x), right: Math.max(start.x, point.x),
    top: Math.min(start.y, point.y), bottom: Math.max(start.y, point.y),
  }
}
function finishArea(event?: PointerEvent) {
  if (!area || (event && area.pointer !== event.pointerId)) return
  if (event?.type === 'pointerup') updateArea(event)
  const { pointer, mode } = area
  const rect = areaRect.value
  area = undefined
  areaRect.value = undefined
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (event?.type !== 'pointerup' || !rect || !scene) return
  if (mode === 'zoom') {
    if (scene.zoomToArea(rect.left, rect.top, rect.right, rect.bottom)) workspace.cancelZoomArea()
  } else {
    const selection = rect.right - rect.left >= 3 && rect.bottom - rect.top >= 3
      ? scene.selectAssemblyInRect(rect) : { moduleIds: [], wires: [] }
    group.value = selection.moduleIds
    groupWires.value = selection.wires.filter(wire => jumperViews.value.has(wireKey(wire)))
    selected.value = group.value.length === 1 && !groupWires.value.length ? group.value[0] : ''
    selectedWire.value = groupWires.value.length === 1 && !group.value.length ? groupWires.value[0] : undefined
    workspace.cancelMarquee()
  }
}
function cancelArea() {
  finishArea()
  workspace.cancelZoomArea()
  workspace.cancelMarquee()
}
function millimeters(p: Point3): [number, number, number] {
  return [p.x / MM_TO_WORLD, p.y / MM_TO_WORLD, p.z / MM_TO_WORLD]
}
function translate(item: NativeAssembly['placements'][number], delta_mm: [number, number, number]) {
  if (props.disabled || !item.movable || !delta_mm.every(Number.isFinite) || delta_mm.every(delta => delta === 0)) return
  placementError.value = ''
  try {
    if (item.physical) {
      const part = exactPart(item)
      if (!part) throw Error('The exact physical package is unavailable.')
      const position = item.position.map((value, index) => value + delta_mm[index]) as [number, number, number]
      checkClearance(item.id, nativeRigidPlacementGeometry(part, { ...item, position }))
    }
    emit('edit', { kind: 'move_instance', instance: item.id, delta_mm })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The placement cannot be moved.'
  }
}

function releaseMount(item: AssemblyItem, delta_mm: [number, number, number]) {
  const part = exactPart(item)
  const transform = item.transform
  if (props.disabled || !item.releasable || !part || !transform) return
  const position: [number, number, number] = [item.position[0] + delta_mm[0], 0, item.position[2] + delta_mm[2]]
  const world = nativeWorldUnits(position)
  if (dockingBoards().some(board => {
    const size = getBreadboardGeometrySpec(board.type)?.size
    if (!size) return false
    const local = worldToModuleLocal(world, board)
    return Math.abs(local.x) <= size[0] / 2 && Math.abs(local.z) <= size[2] / 2
  })) {
    placementError.value = 'Choose new contacts to reanchor this mounted part.'
    return
  }
  try {
    checkClearance(item.id, nativeRigidPlacementGeometry(part, { ...item, position, mount: null }))
    const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = transform
    const rotation = new Quaternion(), scale = new Vector3()
    new Matrix4().set(xx, xy, xz, 0, yx, yy, yz, 0, zx, zy, zz, 0, 0, 0, 0, 1)
      .decompose(new Vector3(), rotation, scale)
    emit('edit', { kind: 'release_mount', instance: item.id, translation_mm: position,
      rotation_xyzw: rotation.toArray(), scale: scale.toArray() })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The mount cannot be released here.'
  }
}

function move(axis: number, amount: number) {
  if (props.disabled || !placement.value?.movable) return
  const delta_mm: [number, number, number] = [0, 0, 0]
  delta_mm[axis] = amount
  translate(placement.value, delta_mm)
}
function moveGroup(members: AssemblyItem[], delta_mm: [number, number, number]) {
  if (props.disabled || delta_mm.every(value => value === 0)) return
  const instances = members.map(item => item.id)
  try {
    for (const item of members) {
      const part = exactPart(item)
      if (!item.physical || !part || item.board) continue
      const position = item.position.map((value, index) => value + delta_mm[index]) as [number, number, number]
      checkClearance(item.id, nativeRigidPlacementGeometry(part, { ...item, position }), undefined, [], instances)
    }
    emit('edit', { kind: 'move_instances', instances, delta_mm })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The selection cannot be moved.'
  }
}
function rotate(item: NativeAssembly['placements'][number], direction: number) {
  const part = exactPart(item)
  const step = rotationSnapStep(boardType(item) ?? part?.editorType)
  commitRotation(item, direction * step)
}
function commitRotation(item: AssemblyItem, degrees: number) {
  if (props.disabled || !item.movable || !degrees) return
  placementError.value = ''
  const part = exactPart(item)
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), degrees * Math.PI / 180)
  const rotation = new Quaternion(...item.local_pose.rotation_xyzw).premultiply(turn).normalize()
  try {
    if (item.physical && !item.board) {
      if (!part) throw Error('The exact physical package is unavailable.')
      const matrix = new Matrix4().makeRotationFromQuaternion(rotation).scale(new Vector3(...item.local_pose.scale)).elements
      const transform = [matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]] as const
      checkClearance(item.id, nativeRigidPlacementGeometry(part, { ...item, transform }))
    }
    emit('edit', { kind: 'rotate_instance', instance: item.id, rotation_xyzw: rotation.toArray() })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The placement cannot be rotated.'
  }
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { finishDrag(); cancelArea(); clearWireDraft(); cancelPartPlacement(); return }
  if (!props.disabled && (event.ctrlKey || event.metaKey)) {
    const key = event.key.toLowerCase()
    if (key === 'c' && jumper.value) { event.preventDefault(); keepWireCopy(); return }
    if (key === 'v' && clipboard.value) { event.preventDefault(); startCopy(); return }
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (wireStart.value && wirePoints.value.length) {
      event.preventDefault()
      wirePoints.value = wirePoints.value.slice(0, -1)
      return
    }
    if (jumper.value && !props.disabled) {
      event.preventDefault()
      if (wireEdit.value?.kind === 'bend') removeBend()
      else emit('edit', { kind: 'remove_physical_link', link: jumper.value.id })
      return
    }
    if (!props.disabled && group.value.length + groupWires.value.length > 1) {
      event.preventDefault()
      const jumpers = groupWires.value.flatMap(wire => {
        const entry = jumperViews.value.get(wireKey(wire))
        return entry ? [entry.id] : []
      })
      emit('edit', { kind: 'remove_assembly_selection', instances: group.value, jumpers })
      return
    }
  }
  if (!placement.value || props.disabled || area) return
  const direction = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [2, -1], ArrowDown: [2, 1] }[event.key]
  if (direction && placement.value.movable) {
    event.preventDefault()
    move(direction[0], direction[1] * (workspace.snap ? 0.5 : 0.1) / MM_TO_WORLD)
  } else if (event.key.toLowerCase() === 'r') {
    event.preventDefault()
    rotate(placement.value, 1)
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    emit('edit', { kind: 'remove_assembly_instance', instance: placement.value.id })
  }
}
function place(kind: 'board' | 'component') {
  if (props.disabled || !library.value || !coordinates.value.every(Number.isFinite)) return
  const instance = 'part-' + crypto.randomUUID()
  const translation_mm = [...coordinates.value] as [number, number, number]
  if (kind === 'board') {
    const entry = library.value.boards[Number(board.value)]
    if (board.value !== '' && entry) {
      emit('place', schematic.value, {
        kind, instance, translation_mm, library: entry.library, board: entry.board, revision: entry.revision,
      })
    }
  } else if (library.value.instances.includes(component.value)) {
    emit('place', schematic.value, { kind, instance, translation_mm, schematic_instance: component.value })
  }
}

function mountRigid() {
  const item = placement.value, definition = boardDefinition.value, support = selectedBoard.value
  if (props.disabled || !library.value || !item?.physical || !definition || !support || !contacts.value.includes(anchor.value)) return
  try {
    const part = exactPart(item)
    if (!part) throw Error('The exact physical package is unavailable.')
    const fit = nativeRigidMount(part, support, definition, anchor.value, turns.value)
    checkClearance(item.id, fit.geometry, support.id, fit.contacts.map(binding => binding.contact))
    emit('place', schematic.value, {
      kind: 'rigid_mount', instance: item.id, board: support.id,
      anchor: anchor.value, quarter_turns: turns.value,
    })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The rigid placement is invalid.'
  }
}

function mountFlexible() {
  const fitted = flexiblePackage.value, board = boardDefinition.value, item = placement.value, support = selectedBoard.value
  if (props.disabled || !library.value || !item?.physical || !fitted || !board || !support) return
  const type = breadboardTypeForRevision(board.board, board.revision)
  const first = board.catalog_contacts?.[anchor.value], second = board.catalog_contacts?.[secondContact.value]
  if (!type || !first || !second) return
  try {
    const { part, profile } = fitted
    const fit = planFlexibleFootprint(part, profile, type, first, second)
    const geometry = resolveFlexibleFootprint(part, profile, type, fit.contacts, fit.leads, fit, true, fit.template)
    checkClearance(item.id, nativeFlexiblePlacementGeometry(part, geometry, support), support.id, [anchor.value, secondContact.value])
    const [x, y, z] = rotationMatrix(fit.rotation)
    const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().set(
      x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 0, 0, 1,
    ))
    emit('place', schematic.value, {
      kind: 'flexible_mount', instance: item.id, board: mountBoard.value,
      profile: part.id + '.' + profile.id, profile_revision: 'r' + profile.revision,
      transform: { translation_mm: millimeters(fit.position), rotation_xyzw: rotation.toArray(), scale: [1, 1, 1] },
      routes: fit.contacts.map(binding => ({
        terminal: binding.pinId, contact: binding.contactId === first ? anchor.value : secondContact.value,
        control_points_mm: fit.leads.find(lead => lead.pinId === binding.pinId)!.controlPoints.map(millimeters),
      })),
    })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The flexible placement is invalid.'
  }
}
</script>

<template>
  <section aria-label="Native 3D assembly">
    <div class="assembly-viewport" id="workbench-view-3d">
      <canvas ref="canvas" tabindex="0" aria-label="Assembly placement origins" :class="{ dragging, 'area-mode': workspace.zoomAreaActive || workspace.marqueeActive }"
        @pointerdown.capture="beginDrag" @pointermove="previewDrag" @keydown="keydown"
        @dragover.prevent @drop.prevent="dropAssemblyPart"
        @dblclick="addBend" @contextmenu="openWireMenu"
        @pointerup="finishDrag" @pointercancel="finishDrag" @lostpointercapture="finishDrag"
        @webglcontextlost="loseContext" @webglcontextrestored="restoreContext" />
      <div v-if="areaRect" class="area-rectangle" :style="areaStyle" aria-hidden="true" />
      <WorkspaceNavigator v-if="!graphicsError" :camera-quaternion="orientation"
        @orbit="(degrees, pitch) => navigate(controller => controller.orbit(degrees, pitch))"
        @pan="(horizontal, forward) => navigate(controller => controller.pan(horizontal, forward))"
        @set-view="direction => navigate(controller => controller.setViewOrientation(direction))"
        @reset-view="navigate(controller => controller.resetView())" />
      <WireContextMenu v-if="menu" :x="menu.x" :y="menu.y" :viewport-width="menu.width" :viewport-height="menu.height"
        :can-paste="!!clipboard" :can-edit-selection="!!jumper" @action="wireMenuAction"
        @close="restore => { menu = undefined; if (restore) focus() }" />
    </div>
    <p v-if="graphicsError">{{ graphicsError }}</p>
    <p v-if="pendingPart" aria-live="polite">
      {{ pendingPart === 'LABEL' ? 'Click a board to place the annotation. Escape cancels.' : 'Click the assembly to place the instrument model. Escape cancels.' }}
    </p>
    <LabelPropertiesForm v-if="pendingPart === 'LABEL' || placement?.annotation"
      :properties="pendingPart === 'LABEL' ? labelDraft : placement?.annotation ?? undefined"
      :context-key="pendingPart === 'LABEL' ? 'new-annotation' : selected" :placing="pendingPart === 'LABEL'"
      @update="saveLabel" @cancel="cancelPartPlacement" />
    <p v-if="copy" aria-live="polite">{{ copyError || 'Choose the start contact for this jumper. Right-click or Escape cancels.' }}</p>
    <p v-if="workspace.tool === 'wire'" aria-live="polite">
      {{ !wiringSchematic ? 'Link a schematic to wire this assembly.' : wireStart ? 'Select the other endpoint.' : 'Select a board contact or port.' }}
    </p>
    <WireOptions v-if="workspace.tool === 'wire' || jumper" :color="wireVisual.color" :route-mode="wireVisual.routeMode"
      :layer="wireVisual.layer ?? 0" :can-add="wireEdit?.kind === 'segment'" :can-remove="wireEdit?.kind === 'bend'"
      :can-stack="!!jumper && !disabled" :can-lower-stack="!!stackMove('down')" :can-raise-stack="!!stackMove('up')"
      @color="color => jumper ? editRoute({ ...wireVisual, color }) : workspace.wireColor = color"
      @mode="routeMode => jumper ? editRoute({ ...wireVisual, routeMode }) : workspace.wireRouteMode = routeMode"
      @add="addBend()" @remove="removeBend" @stack="editStack" @route-key="keydown" />
    <button type="button" :disabled="disabled || !design.placements.length || !!graphicsError" @click="fit">
      Fit assembly
    </button>
    <label>Assembly placement
      <select v-model="selected" aria-label="Assembly placement" :disabled="disabled" @change="group = []">
        <option value="">Select an instance</option>
        <option v-for="item in design.placements" :key="item.id" :value="item.id">{{ item.name }} ({{ item.id }})</option>
      </select>
    </label>
    <p v-if="placement">Position (mm) {{ placement.position.join(', ') }}</p>
    <template v-if="placement?.mount">
      <p>Mounted on {{ placement.mount.board }}</p>
      <dl>
        <template v-for="binding in placement.mount.contacts" :key="binding.terminal">
          <dt>{{ binding.terminal }}</dt><dd>{{ binding.contact }}</dd>
        </template>
      </dl>
    </template>
    <fieldset :disabled="disabled || !placement?.movable">
      <legend>Translate by 1 mm</legend>
      <template v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis">
        <button type="button" @click="move(index, -1)">−{{ axis }}</button>
        <button type="button" @click="move(index, 1)">+{{ axis }}</button>
      </template>
    </fieldset>
    <button v-if="placement?.movable" type="button" :disabled="disabled" @click="rotate(placement, 1)">Rotate placement</button>
    <button v-if="placement" type="button" :disabled="disabled"
      @click="emit('edit', { kind: 'remove_assembly_instance', instance: placement.id })">
      Delete placement
    </button>
    <details>
      <summary>Assembly placement and mounting</summary>
      <fieldset :disabled="disabled">
        <label>Placement schematic
          <select v-model="schematic">
            <option value="">Select a schematic</option>
            <option v-for="document in schematics" :key="document.id" :value="document.id">{{ document.title || document.id }}</option>
          </select>
        </label>
        <button type="button" :disabled="!schematic" @click="emit('read', schematic)">Read placements</button>
        <template v-if="library">
          <label v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis">{{ axis }} (mm)
            <input v-model.number="coordinates[index]" type="number" step="any">
          </label>
          <label>Breadboard
            <select v-model="board">
              <option value="">Select a board</option>
              <option v-for="(entry, index) in library.boards" :key="entry.library + entry.board + entry.revision" :value="String(index)">{{ entry.board }}</option>
            </select>
          </label>
          <button type="button" :disabled="!board" @click="place('board')">Add board</button>
          <label>Schematic instance
            <select v-model="component">
              <option value="">Select an instance</option>
              <option v-for="instance in library.instances" :key="instance">{{ instance }}</option>
            </select>
          </label>
          <button type="button" :disabled="!component" @click="place('component')">Add component</button>
          <template v-if="placement?.physical && placedBoards.length">
            <label>Mounting board
              <select v-model="mountBoard" @change="anchor = ''; secondContact = ''">
                <option value="">Select a placed board</option>
                <option v-for="entry in placedBoards" :key="entry.id" :value="entry.id">{{ entry.name }}</option>
              </select>
            </label>
            <label>First terminal contact
              <select v-model="anchor" :disabled="!contacts.length">
                <option value="">Select a contact</option>
                <option v-for="contact in contacts" :key="contact">{{ contact }}</option>
              </select>
            </label>
            <label>Rotation
              <select v-model.number="turns">
                <option v-for="step in [0, 1, 2, 3]" :key="step" :value="step">{{ 90 * step }}°</option>
              </select>
            </label>
            <button type="button" :disabled="!anchor" @click="mountRigid">
              {{ placement.mount ? 'Reanchor rigid mount' : 'Mount rigid footprint' }}
            </button>
            <template v-if="flexiblePackage && boardDefinition?.catalog_contacts">
              <label>Second terminal contact
                <select v-model="secondContact">
                  <option value="">Select a contact</option>
                  <option v-for="contact in contacts" :key="contact" :disabled="contact === anchor">{{ contact }}</option>
                </select>
              </label>
              <button type="button" :disabled="!anchor || !secondContact || anchor === secondContact" @click="mountFlexible">
                {{ placement.mount ? 'Reanchor flexible leads' : 'Mount flexible leads' }}
              </button>
            </template>
          </template>
        </template>
      </fieldset>
    </details>
    <p v-if="placementError" role="alert">{{ placementError }}</p>
  </section>
</template>

<style scoped>
.assembly-viewport { position: relative; }
.assembly-viewport :deep(.workspace-navigator) { right: 12px; }
canvas { display: block; width: 100%; height: 220px; touch-action: none; }
canvas.dragging { cursor: grabbing; }
canvas.area-mode { cursor: crosshair; }
.area-rectangle { position: absolute; border: 1px dashed var(--accent); background: #5ccbb822; pointer-events: none; }
</style>
