<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, toRaw, watch } from 'vue'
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
import { getPartDefinition, getPartForType, MM_TO_WORLD, physicalDescriptorForPart, type PartDefinition } from '../../../data/partCatalog'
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
  nativeContactId, nativeRigidPlacementGeometry, nativeWorldUnits, planNativeMountedContacts, type PlacementGeometry,
} from '../../../electrical/mounting/nativeAssemblyGeometry'
import type { BenchInstrument, BoardAnnotation, DesignEdit, NativeAssembly, NativeAssemblyPlacement, NativeBoardChoice, NativeJumperRoute, NativePhysicalEndpoint, NativeSchematic } from './nativeDesign'
import { nativeJumperRoute as nativeRoute, readNativeJumperRoute } from './nativeJumperRoutes'
import type { ComponentPose, Point3, WireControlPoint, WireIdentity, WireVisual } from '../../../types/circuit'
import { defaultWireVisual, wireKey } from '../../../wires/presentation/wireVisual'
import { dragWireSegment, insertWireBend, moveWireBend, removeWireBend } from '../../../wires/editing/wireRouteEditing'
import { controlPointWorld, endpointLeadPosition, pointDistance, snapWirePoint } from '../../../wires/routing/wireRouting'
import { automaticWireLayer } from '../../../wires/routing/wireStacking'
import { wireCopyAtContact } from '../../../wires/editing/wireClipboard'
import { solveFeasibleWireRoute } from '../../../wires/editing/wireFeasibility'
import { formatEndpoint, parseEndpoint } from '../../../electrical/connectivity/endpoints'
import type { WireEditPick } from '../../../three/scene/SceneManager'
import { supplyControlMaximum, supplyControlValue, type SupplyControl } from '../../../three/instruments/PowerSupplyModel'
import { toggleModuleSelection, toggleWireSelection } from '../../../editor/selection/selection'
import { createContactInteraction, type ContactControlHit } from '../../../editor/interaction/contactInteraction'
import { buildNativeSelectionCopy, captureNativeSelection, nativeSelectionAnchor,
  nativeSelectionContactPoint, nativeSelectionPasteOffset, type NativeSelectionSnapshot } from './nativeAssemblyClipboard'
import { buildSelectionGhostRoutes } from '../../../three/selection/SelectionGhostRoutes'
import { nativePackageAppearance } from './nativePackageParameters'
import type { SceneComponent } from '../../../three/scene/SceneContent'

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
  replaceCapacitor: [instance: string, revision: string, mount?: FlexiblePlacementEdit]
  wire: [schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint, route?: NativeJumperRoute, replaceJumper?: string]
}>()
const canvas = ref<HTMLCanvasElement>()
const workspace = useWorkspaceStore()
const selected = ref('')
const group = ref<string[]>([])
const groupWires = ref<WireIdentity[]>([])
const placement = computed(() => props.design.placements.find(item => item.id === selected.value))
const graphicsError = ref('')
const sceneUpdateError = ref('')
const drawError = ref('')
const sceneReady = ref(false)
const navigationAvailable = computed(() => sceneReady.value && !graphicsError.value && !drawError.value)
const orientation = ref<[number, number, number, number]>([0, 0, 0, 1])
const dragging = ref(false)
const schematic = ref('')
const board = ref('')
const wireStart = ref<NativePhysicalEndpoint>()
const wirePoints = ref<WireControlPoint[]>([])
let wireCursor: Point3 | undefined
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
let groupClipboard: NativeSelectionSnapshot | undefined
const hasGroupClipboard = ref(false)
const groupPreview = ref<'copy' | 'move'>()
let groupSource: NativeSelectionSnapshot | undefined
let pasteStep = 1
let rightGesture: { pointer: number; start: ScreenPoint; moved: boolean } | undefined
const component = ref('')
const mountBoard = ref('')
const anchor = ref('')
const secondContact = ref('')
const turns = ref(0)
const placementError = ref('')
type FlexiblePlacementEdit = Extract<NativeAssemblyPlacement, { kind: 'flexible_mount' }>
const rebuildPreview = ref<{ edit: FlexiblePlacementEdit; placement: NativeAssembly['placements'][number] }>()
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
const heldContact = ref('')
const authoredContacts = computed(() => {
  const byInstance = new Map<string, Record<string, boolean>>()
  for (const row of props.drawing?.initial_controls ?? []) {
    if (row.value !== '0' && row.value !== '1') continue
    const existing = byInstance.get(row.instance) ?? {}
    existing[row.control] = row.value === '1'
    byInstance.set(row.instance, existing)
  }
  return byInstance
})
const contactsGesture = createContactInteraction({
  module(id) {
    const placement = props.design.placements.find(row => row.id === id)
    const part = placement && exactPart(placement)
    if (!placement?.schematic_instance || !part || !props.drawing) return
    return { id, type: part.editorType, physicalDescriptor: physicalDescriptorForPart(part),
      properties: authoredContacts.value.get(placement.schematic_instance) }
  },
  documentId: () => props.wiringSchematic,
  commit(id, patch) {
    const instance = props.design.placements.find(row => row.id === id)?.schematic_instance
    const [control, value] = Object.entries(patch)[0]
    if (instance && !props.disabled) emit('editSchematic', { kind: 'set_initial_control',
      instance, control, value: value ? '1' : '0' })
  },
  momentary(id, pressed) { heldContact.value = pressed ? id : '' },
  releaseMomentary() { heldContact.value = '' },
})
let contactCapture: { pointer: number; hit: ContactControlHit } | undefined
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
const linkedInstances = computed(() => new Map(props.drawing?.instances?.map(instance => [instance.id, instance])))
const flexiblePackage = computed(() => {
  const part = placement.value && exactPart(placement.value)
  if (!part || part.package.pins.length !== 2) return undefined
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
  return profile ? { part, profile } : undefined
})
const canRebuildLeads = computed(() => !!props.wiringSchematic && !!placement.value?.releasable &&
  placement.value.mount?.mode === 'flexible' && !!flexiblePackage.value && !!placement.value.profile)
const replacementCapacitor = computed(() => {
  const item = placement.value
  if (!props.wiringSchematic || !item?.schematic_instance || !item.physical ||
      item.component?.library !== 'cirnet-standard' || item.component.variant !== 'standard' ||
      !(item.mount ? item.releasable : item.movable)) return
  const type = exactPart(item)?.editorType
  if (type === 'GENERIC_CAPACITOR') return getPartForType('GENERIC_CAPACITOR_ELECTROLYTIC')
  if (type === 'GENERIC_CAPACITOR_ELECTROLYTIC') return getPartForType('GENERIC_CAPACITOR')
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
defineExpose({ fit, zoomIn, zoomOut, focus, navigationAvailable })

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
  rebuildPreview.value = undefined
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

function graphicsDetail(message: string, failure: unknown) {
  return failure instanceof Error && failure.message ? message + ' ' + failure.message : message
}

function render() {
  if (!scene) return
  sceneUpdateError.value = ''
  try { syncScene(scene) }
  catch (failure) {
    sceneUpdateError.value = graphicsDetail('Could not prepare the 3D scene.', failure)
  }
}

function syncScene(scene: ReturnType<typeof createSceneManager>) {
  const placements = props.design.placements.map(committed => {
    const candidate = rebuildPreview.value?.placement
    const item = candidate?.id === committed.id ? candidate : committed
    const part = exactPart(item)
    const type = boardType(item) ?? part?.editorType ?? componentType(item)
    const settings = item.schematic_instance && type === 'DC_SUPPLY' ?
      supplySettings.value.get(item.schematic_instance) ?? { voltage: 0, current_limit_a: 0, power_on: false } : undefined
    const linked = item.schematic_instance && linkedInstances.value.get(item.schematic_instance)
    const packageProperties = part && linked && linked.library === 'cirnet-standard' && linked.component === item.component?.id &&
      linked.revision === item.component.revision && linked.variant === item.component.variant
      ? nativePackageAppearance(part, linked.parameters) : undefined
    const contactProperties = part?.package.family === 'switch' && item.schematic_instance
      ? authoredContacts.value.get(item.schematic_instance) : undefined
    const properties = item.annotation ?? settings ?? (heldContact.value === item.id || contactProperties
      ? { ...packageProperties, ...contactProperties, ...(heldContact.value === item.id ? { pressed: true } : {}) }
      : packageProperties)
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
      sceneUpdateError.value = graphicsDetail('Could not render a flexible placement.', error)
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
  const retained = groupWires.value.filter(wire => renderedJumpers.has(wireKey(wire)))
  if (retained.length !== groupWires.value.length) groupWires.value = retained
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
function wirePeers() {
  return [...jumperViews.value.values()].map(item => ({ ...item.wire, metadata: { wireVisual: item.visual } }))
}
function clearWireDraft(cancelClipboard = true) {
  wireStart.value = undefined
  wirePoints.value = []
  wireCursor = undefined
  scene?.clearWireDrawing()
  scene?.setWireDrawingActive(false)
  if (cancelClipboard) { cancelCopy(); cancelGroupPreview() }
}
function editRoute(visual: WireVisual) {
  const current = jumper.value
  if (!current || props.disabled || !scene) return
  const route = nativeRoute(visual)
  if (JSON.stringify(route) === JSON.stringify(nativeRoute(current.visual))) return
  if (!solveFeasibleWireRoute(current.wire, visual, wirePeers(), scene.wireContext)) {
    placementError.value = 'This wire route has insufficient bend or insulation clearance.'
    return
  }
  placementError.value = ''
  emit('edit', { kind: 'edit_jumper_route', jumper: current.id, route })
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

function nativeContact(endpoint: Extract<AssemblyEndpoint, { kind: 'contact' }>): Extract<NativePhysicalEndpoint, { kind: 'contact' }> {
  return { kind: 'contact', board: endpoint.instance, contact: nativeContactId(endpoint.contact) }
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
  groupClipboard = undefined
  hasGroupClipboard.value = false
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
function selectedInstances() { return group.value.length ? group.value : selected.value ? [selected.value] : [] }
function selectedJumpers() {
  const wires = groupWires.value.length ? groupWires.value : selectedWire.value ? [selectedWire.value] : []
  return wires.flatMap(wire => {
    const item = jumperViews.value.get(wireKey(wire))
    return item ? [item.id] : []
  })
}
const hasSelection = computed(() => !!(selectedInstances().length || selectedJumpers().length))

function snapshotGroup() { return captureNativeSelection(toRaw(props.design), selectedInstances(), selectedJumpers()) }
function keepGroupCopy() {
  groupClipboard = snapshotGroup()
  hasGroupClipboard.value = !!groupClipboard
  clipboard.value = undefined
  pasteStep = 1
}
function cancelGroupPreview() {
  if (!groupPreview.value) return
  groupPreview.value = undefined
  groupSource = undefined
  scene?.clearSelectionPreview()
  scene?.setWireDrawingActive(false)
}
function startGroupPreview(mode: 'copy' | 'move') {
  const source = mode === 'copy' ? groupClipboard : snapshotGroup()
  if (!source || props.disabled) return
  groupSource = source
  groupPreview.value = mode
  placementError.value = ''
  scene?.setWireDrawingActive(!!nativeSelectionAnchor(source).contact)
  focus()
}
function previewPose(item: AssemblyItem, delta: Vector3): SceneComponent | undefined {
  const part = exactPart(item), type = boardType(item) ?? part?.editorType ?? componentType(item)
  if (!type) return
  return { id: item.id, type,
    position: nativeWorldUnits(new Vector3(...item.position).add(delta).toArray()),
    rotation: placementYaw(item), properties: item.annotation ?? undefined,
    physicalDescriptor: part && physicalDescriptorForPart(part) }
}
function ghostEndpoint(endpoint: NativePhysicalEndpoint) {
  return formatEndpoint(endpoint.kind === 'contact'
    ? { kind: 'contact', moduleId: endpoint.board, contactId: catalogContactId(endpoint.contact) }
    : { kind: 'port', moduleId: endpoint.instance, portId: endpoint.port })
}
function previewGroup(point: ScreenPoint, commit = false) {
  if (!scene || !groupSource || !groupPreview.value) return
  const source = groupSource
  const { point: anchor, contact } = nativeSelectionAnchor(source)
  if (!anchor) return
  const hit = contact && scene.pickAssemblyEndpoint(point.x, point.y)
  const target = hit && hit.kind === 'contact' ? nativeSelectionContactPoint(props.design.placements, nativeContact(hit)) : undefined
  const cursor = scene.groundPoint(point.x, point.y, contact ? anchor.y * MM_TO_WORLD : 0)
  if (!target && !cursor) { scene.clearSelectionPreview(); return }
  const delta = (target ?? cursor!.divideScalar(MM_TO_WORLD)).sub(anchor)
  if (!contact) delta.y = 0
  const selected = source.placements.map(item => item.id)
  const poses = source.frames.flatMap(item => {
    const pose = previewPose(item, selected.includes(item.id) ? delta : zero)
    return pose ? [pose] : []
  })
  const captured = source.frames.flatMap(item => { const pose = previewPose(item, zero); return pose ? [pose] : [] })
  const wires = source.jumpers.map(item => ({
    source: ghostEndpoint({ kind: 'contact', ...item.start }),
    destination: ghostEndpoint({ kind: 'contact', ...item.end }),
    metadata: { wireVisual: readNativeJumperRoute(item) },
  }))
  const move = groupPreview.value === 'move'
  let valid = false
  let candidate: ReturnType<typeof buildNativeSelectionCopy> | undefined
  try {
    if (contact && !target) throw Error('Choose a declared contact for this selection.')
    if (move) {
      if (source.jumpers.length || source.physicalLinks.length || source.placements.some(item => !item.movable)) {
        throw Error('Use movable assembly placements for a group move.')
      }
    } else {
      candidate = buildNativeSelectionCopy(toRaw(props.design), source, delta.toArray(), () => 'copy-' + crypto.randomUUID())
      if (candidate.links.length) {
        if (!props.wiringSchematic) throw Error('Link a schematic to copy physical connections.')
        candidate.schematic = props.wiringSchematic
      }
    }
    placementError.value = ''
    valid = true
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The selection cannot be placed here.'
  }
  const world = nativeWorldUnits(delta.toArray())
  const routes = buildSelectionGhostRoutes(captured, wires, wires, p => ({ x: p.x + world.x, y: p.y + world.y, z: p.z + world.z }))
  scene.setSelectionPreview(poses, [], { moduleIds: selected, wires }, valid, routes)
  if (!commit || !valid) return
  if (move) { cancelGroupPreview(); moveGroup(source.placements, delta.toArray()); return }
  if (candidate) emit('edit', candidate)
}
function pasteGroup() {
  if (!groupClipboard || props.disabled) return
  try {
    const delta = nativeSelectionPasteOffset(groupClipboard, pasteStep)
    const candidate = buildNativeSelectionCopy(toRaw(props.design), groupClipboard, delta, () => 'copy-' + crypto.randomUUID())
    if (candidate.links.length) {
      if (!props.wiringSchematic) throw Error('Link a schematic to copy physical connections.')
      candidate.schematic = props.wiringSchematic
    }
    emit('edit', candidate)
    pasteStep++
    placementError.value = ''
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The selection cannot be pasted.'
  }
}
function openWireMenu(event: MouseEvent) {
  if (copyContextCancelled) { copyContextCancelled = false; event.preventDefault(); return }
  if (rightGesture?.moved) { rightGesture = undefined; event.preventDefault(); return }
  rightGesture = undefined
  if (copy.value || groupPreview.value || wireStart.value || workspace.zoomAreaActive || workspace.marqueeActive) {
    if (area) cancelArea()
    event.preventDefault()
    return
  }
  if (props.disabled || workspace.tool !== 'select' || !canvas.value || pendingPart.value) return
  const bounds = canvas.value.getBoundingClientRect()
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top
  const hit = scene?.pick(x, y)
  if (hit?.kind === 'wire' && jumperViews.value.has(wireKey(hit))) {
    if (![selectedWire.value, ...groupWires.value].some(wire => wire && wireKey(wire) === wireKey(hit))) {
      selectSingle('')
      selectedWire.value = { source: hit.source, destination: hit.destination }
    }
  } else {
    const id = scene?.pickAssemblyPlacement(x, y)
    if (!id || !selectedInstances().includes(id)) { selectSingle(id ?? ''); selectedWire.value = undefined }
  }
  if (!hasSelection.value && !clipboard.value && !hasGroupClipboard.value) return
  event.preventDefault()
  menu.value = { x, y, width: bounds.width, height: bounds.height }
}
function wireMenuAction(action: 'delete' | 'duplicate' | 'paste' | 'move') {
  const selected = jumper.value
  menu.value = undefined
  if (action === 'paste' && groupClipboard) { pasteGroup(); focus(); return }
  if (action !== 'paste' && !selected && hasSelection.value) {
    if (action === 'delete') deleteSelection()
    else if (action === 'move') startGroupPreview('move')
    else { keepGroupCopy(); startGroupPreview('copy') }
    focus()
    return
  }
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
  let renderer: WebGLRenderer
  try { renderer = new WebGLRenderer({ canvas: canvas.value, antialias: true }) }
  catch (failure) {
    graphicsError.value = graphicsDetail('Could not create a WebGL context. Use the placement list to select an instance.', failure)
    return
  }
  try {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    scene = createSceneManager({
      renderer, canvas: canvas.value,
      onNavigationChange: ({ zoom, minZoom, maxZoom }) => workspace.setReportedZoom(zoom, minZoom, maxZoom),
      onRender: () => {
        drawError.value = ''
        const next = scene?.cameraQuaternion()
        if (next && next.some((coordinate, axis) => coordinate !== orientation.value[axis])) orientation.value = next
      },
      onRenderError: failure => { drawError.value = graphicsDetail('Could not draw the 3D viewport.', failure) },
    })
    render()
    observer = observeElementSize(canvas.value, (width, height) => {
      scene?.resize(width, height)
      if (!framed && width && height) framed = scene?.fitCircuit() ?? false
    })
    document.addEventListener('visibilitychange', visibilityChanged)
    visibilityChanged()
    sceneReady.value = true
  } catch (failure) {
    observer?.disconnect()
    if (scene) scene.dispose()
    else renderer.dispose()
    scene = undefined
    graphicsError.value = graphicsDetail('Could not initialize the 3D scene. Use the placement list to select an instance.', failure)
  }
})
watch(() => props.design, () => {
  rebuildPreview.value = undefined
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
watch(() => props.disabled, disabled => { if (disabled) { finishDrag(); cancelArea(); rebuildPreview.value = undefined } })
watch([selected, () => props.wiringSchematic], () => { rebuildPreview.value = undefined })
watch([() => props.design, () => props.disabled, () => workspace.tool, supplySettings, linkedInstances,
  selected, group, groupWires, selectedWire, rebuildPreview, heldContact, authoredContacts], render)
watch([() => workspace.zoomAreaActive, () => workspace.marqueeActive], ([zoom, marquee]) => {
  if (!zoom && !marquee) finishArea()
  if (marquee) { selected.value = ''; group.value = []; groupWires.value = []; selectedWire.value = undefined }
})
watch(() => props.requestedAssemblyPart, request => {
  if (request) { labelDraft.value = normalizeLabelProperties(); pendingPart.value = request.type }
}, { immediate: true })
watch(() => workspace.tool, () => {
  rebuildPreview.value = undefined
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
  if (!scene || props.disabled || rebuildPreview.value || drag || supplyDrag || pan || wireDrag || contactCapture) return
  const point = viewportPoint(event)
  if (!point) return
  if (pendingPart.value && (event.button === 0 || event.button === 2)) {
    if (event.button === 2 || placePendingPart(pendingPart.value, point)) cancelPartPlacement()
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (groupPreview.value && !workspace.marqueeActive && !workspace.zoomAreaActive) {
    if (event.button === 2) { copyContextCancelled = true; cancelGroupPreview() }
    else if (event.button === 0) previewGroup(point, true)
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
    if (event.button === 2) { copyContextCancelled = true; cancelArea(); return }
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
  if (event.button === 2) {
    rightGesture = { pointer: event.pointerId, start: point, moved: false }
    return
  }
  if (event.button !== 0 || event.altKey) return
  if (workspace.tool === 'select' && !event.ctrlKey && !event.metaKey &&
    (beginContactControl(event, point) || beginSupplyControl(event, point))) return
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
      const key = endpointKey(visual)
      scene.registerAssemblyEndpoint(key, visual)
      scene.setWireDrawingActive(native.kind === 'contact')
      const source = native.kind === 'contact' ? scene.wireContext.endpoint(key) : null
      if (source) {
        const lead = endpointLeadPosition(source, draftVisual(), scene.wireContext)
        wireCursor = pointDistance(lead, source.position) > 1e-8 ? lead : { ...lead, y: lead.y + .1 }
        previewWireDrawing()
      }
    }
    else if (JSON.stringify(start) !== JSON.stringify(native)) {
      let route: NativeJumperRoute | undefined
      if (start.kind === 'contact' && native.kind === 'contact') {
        const wire = { source: endpointKey(visualEndpoint(start)), destination: endpointKey(endpoint) }
        scene.registerAssemblyEndpoint(wire.destination, endpoint)
        const visual = draftVisual(), peers = wirePeers()
        visual.layer = automaticWireLayer(wire, visual, peers, scene.wireContext)
        route = nativeRoute(visual)
      }
      clearWireDraft()
      emit('wire', props.wiringSchematic, start, native, route)
    }
    return
  }
  if (beginWireEdit(event, point)) return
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
  const transform = scene.pickGizmo(point.x, point.y)
  if (transform && transform.id === placement.value?.id && placement.value.movable) {
    if (transform.handle === 'delete') emit('edit', { kind: 'remove_assembly_instance', instance: transform.id })
    else startTransform(event, point, placement.value, transform.handle, scene.gizmoOrigin() ?? transform.point)
    event.preventDefault()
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
  const support = scene.wireSupportModule(point.x, point.y)
  const position = scene.wireRoutingPoint(point.x, point.y, support?.id ?? start.board, visual)
  if (!position) return
  wireCursor = position
  if (addCorner) {
    const anchor = snapWirePoint(position, support, workspace.snap, bypassSnap)
    const previous = wirePoints.value.at(-1)
    const atCorner = previous && JSON.stringify(previous) === JSON.stringify(anchor)
    wirePoints.value = atCorner ? wirePoints.value.slice(0, -1) : [...wirePoints.value, anchor]
    wireCursor = controlPointWorld(anchor, scene.wireContext) ?? position
  }
  previewWireDrawing()
}
function previewWireDrawing() {
  const start = wireStart.value
  if (!scene || start?.kind !== 'contact' || !wireCursor) return
  const source = endpointKey(visualEndpoint(start))
  scene.previewWireDrawing({ source, destination: '' }, draftVisual(), wireCursor)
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
  const point = event?.type === 'pointerup' ? viewportPoint(event) : undefined
  const moved = point && Math.hypot(point.x - wireDrag.start.x, point.y - wireDrag.start.y) >= 4
  if (moved && event) {
    wireDrag.next = undefined
    previewWireEdit(event)
  }
  const { pointer, hit, next } = wireDrag
  wireDrag = undefined
  scene?.previewWireVisual(hit.wire, null)
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (moved && next) editRoute(next)
}
function addBend(event?: MouseEvent) {
  const wire = selectedWire.value
  if (!scene || !wire || !jumper.value || props.disabled || copy.value || groupPreview.value) return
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
function beginContactControl(event: PointerEvent, point: ScreenPoint) {
  const hit = scene?.pickAssemblyContactControl(point.x, point.y)
  if (!hit || !contactsGesture.begin(event.pointerId, hit)) return false
  contactCapture = { pointer: event.pointerId, hit }
  selectSingle(hit.id)
  event.preventDefault()
  event.stopPropagation()
  scene?.lockPointer(true)
  canvas.value?.setPointerCapture(event.pointerId)
  return true
}
function finishContactControl(event?: PointerEvent) {
  if (!contactCapture || event && contactCapture.pointer !== event.pointerId) return
  const { pointer, hit } = contactCapture
  contactCapture = undefined
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (event?.type === 'pointerup') {
    const point = viewportPoint(event)
    const target = point && scene?.pickAssemblyContactControl(point.x, point.y)
    contactsGesture.end(pointer, hit.id === target?.id && hit.property === target.property)
  } else contactsGesture.cancel(pointer)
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
  if (!delta || drag.item.mount || event.altKey || !workspace.snap) return delta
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
  if (contactCapture) return
  if (supplyDrag) { previewSupplyDrag(event); return }
  if (area) { updateArea(event); return }
  if (wireDrag) { previewWireEdit(event); return }
  const point = viewportPoint(event)
  if (rightGesture && point && event.pointerId === rightGesture.pointer) {
    const { start } = rightGesture
    rightGesture.moved ||= Math.hypot(point.x - start.x, point.y - start.y) >= 4
  }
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
  if (groupPreview.value && point && !props.disabled) { previewGroup(point); return }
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
  if (contactCapture) { finishContactControl(event); return }
  if (rightGesture && event?.pointerId === rightGesture.pointer) {
    const point = viewportPoint(event), { start } = rightGesture
    rightGesture.moved ||= event.type !== 'pointerup' ||
      !!point && Math.hypot(point.x - start.x, point.y - start.y) >= 4
  }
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
    else if (item.releasable) releaseMount(item, millimeters(delta), workspace.snap && !event?.altKey)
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
  if (event && event.type !== 'pointerup') {
    workspace.cancelZoomArea()
    workspace.cancelMarquee()
    return
  }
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

function releaseMount(item: AssemblyItem, delta_mm: [number, number, number], snap: boolean) {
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
    transformMount(item, delta_mm, 0, snap)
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

function transformMount(item: AssemblyItem, delta: [number, number, number], degrees: number, snap: boolean) {
  if (!item.releasable || !item.mount || props.disabled) return
  placementError.value = ''
  try {
    const part = exactPart(item)
    const board = placedBoards.value.find(candidate => candidate.id === item.mount?.board)
    const boardRef = board?.board
    const definition = library.value?.boards.find(entry => entry.board === boardRef?.id &&
      entry.revision === boardRef.revision && entry.library === boardRef.library)
    if (!part || !board || !definition || !library.value) throw Error('Read the exact board and package before moving a mount.')
    const { contacts, apply, type } = planNativeMountedContacts(item, board, definition, delta, degrees, snap)
    const targetContacts = contacts.map(binding => binding.contact)
    if (!degrees && contacts.every((binding, index) => binding.contact === item.mount?.contacts[index].contact)) return
    if (item.mount.mode === 'rigid') {
      const first = contacts.find(binding => binding.terminal === part.package.pins[0]?.id)
      const quarterTurns = ((Math.round((placementYaw(item) + degrees) / 90) % 4) + 4) % 4
      if (!first || degrees % 90) throw Error('A rigid mount requires exact quarter turns.')
      const fit = nativeRigidMount(part, board, definition, first.contact, quarterTurns)
      if (fit.contacts.some(binding => !contacts.some(target => target.terminal === binding.terminal && target.contact === binding.contact))) {
        throw Error('This rotation does not preserve the exact mounted footprint.')
      }
      checkClearance(item.id, fit.geometry, board.id, targetContacts)
      emit('place', schematic.value, { kind: 'rigid_mount', instance: item.id, board: board.id, anchor: first.contact, quarter_turns: quarterTurns })
      return
    }
    const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
    if (!profile || !item.profile || !item.mount.leads || !flexiblePlacement(item, part)) throw Error('The exact flexible mount is unavailable.')
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), degrees * Math.PI / 180)
    const rotation = new Quaternion(...item.local_pose.rotation_xyzw).premultiply(turn).normalize()
    const angles = new Euler().setFromQuaternion(rotation, 'YXZ')
    const position = apply(nativeWorldUnits(item.local_pose.translation_mm))
    const anchors = contacts.map(binding => ({ pinId: binding.terminal, contactId: catalogContactId(binding.contact) }))
    const leads = item.mount.leads.map(lead => ({ pinId: lead.terminal, controlPoints: lead.control_points_mm.map(point => apply(nativeWorldUnits(point))) }))
    const { template } = planFlexibleFootprint(part, profile, type, anchors[0].contactId, anchors[1].contactId)
    const deg = 180 / Math.PI
    const geometry = resolveFlexibleFootprint(part, profile, type, anchors, leads, {
      position, rotation: { x: angles.x * deg, y: angles.y * deg, z: angles.z * deg },
    }, true, template)
    checkClearance(item.id, nativeFlexiblePlacementGeometry(part, geometry, board), board.id, targetContacts)
    emit('place', schematic.value, {
      kind: 'flexible_mount', instance: item.id, board: board.id, profile: item.profile.id, profile_revision: item.profile.revision,
      transform: { translation_mm: millimeters(position), rotation_xyzw: rotation.toArray(), scale: [1, 1, 1] },
      routes: contacts.map(binding => ({ ...binding,
        control_points_mm: leads.find(lead => lead.pinId === binding.terminal)!.controlPoints.map(millimeters),
      })),
    })
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The mounted transform is invalid.'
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
  if (props.disabled || !degrees) return
  if (item.releasable) { transformMount(item, [0, 0, 0], degrees, false); return }
  if (!item.movable) return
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
function deleteSelection() {
  const instances = selectedInstances(), jumpers = selectedJumpers()
  if (instances.length + jumpers.length > 1) emit('edit', { kind: 'remove_assembly_selection', instances, jumpers })
  else if (instances[0]) emit('edit', { kind: 'remove_assembly_instance', instance: instances[0] })
  else if (jumpers[0]) emit('edit', { kind: 'remove_physical_link', link: jumpers[0] })
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { finishDrag(); cancelArea(); clearWireDraft(); cancelPartPlacement(); rebuildPreview.value = undefined; return }
  if (props.disabled || rebuildPreview.value || pendingPart.value || copy.value || groupPreview.value ||
      workspace.zoomAreaActive || workspace.marqueeActive || drag || supplyDrag || pan || wireDrag || contactCapture) return
  if (!wireStart.value && (event.ctrlKey || event.metaKey)) {
    const key = event.key.toLowerCase()
    if (key === 'c' && hasSelection.value) {
      event.preventDefault()
      if (jumper.value) keepWireCopy()
      else keepGroupCopy()
      return
    }
    if (key === 'v' && groupClipboard) { event.preventDefault(); cancelGroupPreview(); pasteGroup(); return }
    if (key === 'v' && clipboard.value) { event.preventDefault(); startCopy(); return }
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (wireStart.value && wirePoints.value.length) {
      event.preventDefault()
      wirePoints.value = wirePoints.value.slice(0, -1)
      previewWireDrawing()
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
      deleteSelection()
      return
    }
  }
  if (!placement.value || props.disabled || area) return
  const direction = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [2, -1], ArrowDown: [2, 1] }[event.key]
  if (direction && (placement.value.movable || placement.value.releasable)) {
    event.preventDefault()
    const amount = direction[1] * (workspace.snap ? 0.5 : 0.1) / MM_TO_WORLD
    if (placement.value.releasable) {
      const delta: [number, number, number] = [0, 0, 0]
      delta[direction[0]] = amount
      transformMount(placement.value, delta, 0, true)
    } else move(direction[0], amount)
  } else if (event.key.toLowerCase() === 'r') {
    event.preventDefault()
    rotate(placement.value, event.shiftKey ? 2 : 1)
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
function planExistingMount(item: AssemblyItem, part: PartDefinition, mount: NonNullable<AssemblyItem['mount']>) {
  const support = placedBoards.value.find(board => board.id === mount.board)
  const type = support && boardType(support)
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
  const first = mount.contacts.find(binding => binding.terminal === part.package.pins[0]?.id)
  const second = mount.contacts.find(binding => binding.terminal === part.package.pins[1]?.id)
  if (!support || !type || !profile || !first || !second || mount.contacts.length !== 2) {
    throw Error('The exact mounted terminal contacts are unavailable.')
  }
  const fit = planFlexibleFootprint(part, profile, type, catalogContactId(first.contact), catalogContactId(second.contact))
  const geometry = resolveFlexibleFootprint(part, profile, type, fit.contacts, fit.leads, fit, true, fit.template)
  checkClearance(item.id, nativeFlexiblePlacementGeometry(part, geometry, support), support.id, [first.contact, second.contact])
  const [x, y, z] = geometry.matrix
  const local = new Matrix4().set(x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 0, 0, 1)
  const rotation = new Quaternion().setFromRotationMatrix(local)
  const transform: AssemblyItem['local_pose'] =
    { translation_mm: millimeters(fit.position), rotation_xyzw: rotation.toArray(), scale: [1, 1, 1] }
  const routes = mount.contacts.map(binding => ({ ...binding,
    control_points_mm: fit.leads.find(lead => lead.pinId === binding.terminal)!.controlPoints.map(millimeters),
  }))
  const frame = support.transform ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]
  local.setPosition(...transform.translation_mm)
  const [a, b, c] = support.position
  const world = new Matrix4().set(frame[0], frame[1], frame[2], a, frame[3], frame[4], frame[5], b,
    frame[6], frame[7], frame[8], c, 0, 0, 0, 1).multiply(local).elements
  const edit: FlexiblePlacementEdit = { kind: 'flexible_mount', instance: item.id, board: support.id,
    profile: part.id + '.' + profile.id, profile_revision: 'r' + profile.revision, transform, routes }
  const placement: AssemblyItem = { ...item, local_pose: transform, position: [world[12], world[13], world[14]],
    transform: [world[0], world[4], world[8], world[1], world[5], world[9], world[2], world[6], world[10]],
    mount: { ...mount, mode: 'flexible', leads: routes.map(({ terminal, control_points_mm }) => ({ terminal, control_points_mm })) } }
  return { edit, placement }
}

function previewLeadRebuild() {
  const item = placement.value, mount = item?.mount, fitted = flexiblePackage.value
  if (props.disabled || !canRebuildLeads.value || !item?.profile || !mount || !fitted) return
  placementError.value = ''
  try {
    const { part, profile } = fitted
    if (item.profile.id !== part.id + '.' + profile.id || item.profile.revision !== 'r' + profile.revision) {
      throw Error('The exact stored mechanical profile is unavailable.')
    }
    rebuildPreview.value = planExistingMount(item, part, mount)
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The mounted leads could not be rebuilt.'
  }
}

function applyLeadRebuild() {
  const candidate = rebuildPreview.value
  if (props.disabled || !candidate || candidate.edit.instance !== selected.value || !props.wiringSchematic) return
  rebuildPreview.value = undefined
  emit('place', props.wiringSchematic, candidate.edit)
}

function replaceCapacitor() {
  const item = placement.value, next = replacementCapacitor.value
  if (props.disabled || rebuildPreview.value || !item?.schematic_instance || !next) return
  placementError.value = ''
  try {
    let geometry: FlexiblePlacementEdit | undefined
    if (item.mount) {
      const terminals = next.editorType === 'GENERIC_CAPACITOR_ELECTROLYTIC'
        ? new Map([['A', 'PLUS'], ['B', 'MINUS']])
        : new Map([['PLUS', 'A'], ['MINUS', 'B']])
      const contacts = item.mount.contacts.map(binding => {
        const terminal = terminals.get(binding.terminal)
        if (!terminal) throw Error('An original terminal has no replacement.')
        return { terminal, contact: binding.contact }
      })
      geometry = planExistingMount(item, next, { ...item.mount, contacts }).edit
    } else {
      checkClearance(item.id, nativeRigidPlacementGeometry(next, item))
    }
    emit('replaceCapacitor', item.schematic_instance, 'r' + next.revision, geometry)
  } catch (failure) {
    placementError.value = failure instanceof Error ? failure.message : 'The capacitor cannot be replaced at its current location.'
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
      <WorkspaceNavigator v-if="navigationAvailable" :camera-quaternion="orientation"
        @orbit="(degrees, pitch) => navigate(controller => controller.orbit(degrees, pitch))"
        @pan="(horizontal, forward) => navigate(controller => controller.pan(horizontal, forward))"
        @set-view="direction => navigate(controller => controller.setViewOrientation(direction))"
        @reset-view="navigate(controller => controller.resetView())" />
      <WireContextMenu v-if="menu" :x="menu.x" :y="menu.y" :viewport-width="menu.width" :viewport-height="menu.height"
        :can-paste="!!clipboard || hasGroupClipboard" :can-edit-selection="hasSelection" @action="wireMenuAction"
        @close="restore => { menu = undefined; if (restore) focus() }" />
    </div>
    <p v-if="graphicsError || sceneUpdateError || drawError" class="assembly-graphics-message" role="alert">
      {{ graphicsError || sceneUpdateError || drawError }}
    </p>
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
    <button type="button" :disabled="disabled || !design.placements.length || !navigationAvailable" @click="fit">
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
    <template v-if="canRebuildLeads">
      <button v-if="!rebuildPreview" type="button" :disabled="disabled" @click="previewLeadRebuild">Preview rebuilt leads</button>
      <template v-else>
        <button type="button" :disabled="disabled" @click="applyLeadRebuild">Apply rebuilt leads</button>
        <button type="button" @click="rebuildPreview = undefined">Cancel lead rebuild</button>
      </template>
    </template>
    <button v-if="replacementCapacitor" type="button" :disabled="disabled || !!rebuildPreview" @click="replaceCapacitor">
      Replace with {{ replacementCapacitor.editor.displayName || replacementCapacitor.name }}
    </button>
    <fieldset :disabled="disabled || !!rebuildPreview || !placement?.movable">
      <legend>Translate by 1 mm</legend>
      <template v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis">
        <button type="button" @click="move(index, -1)">−{{ axis }}</button>
        <button type="button" @click="move(index, 1)">+{{ axis }}</button>
      </template>
    </fieldset>
    <button v-if="placement?.movable" type="button" :disabled="disabled" @click="rotate(placement, 1)">Rotate placement</button>
    <button v-if="placement" type="button" :disabled="disabled || !!rebuildPreview"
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
.assembly-viewport { position: relative; block-size: max(12rem, 100cqb); }
.assembly-viewport :deep(.workspace-navigator) { right: 12px; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; }
.assembly-graphics-message {
  position: sticky;
  bottom: 0;
  margin: 0;
  padding: 6px 10px;
  background: var(--cedl-danger-bg);
}
canvas.dragging { cursor: grabbing; }
canvas.area-mode { cursor: crosshair; }
.area-rectangle { position: absolute; border: 1px dashed var(--accent); background: #5ccbb822; pointer-events: none; }
</style>
