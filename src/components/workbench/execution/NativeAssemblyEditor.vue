<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Euler, Matrix4, Quaternion, Vector3, WebGLRenderer } from 'three'
import { observeElementSize } from '../../../composables/workbench/frameTasks'
import { createSceneManager } from '../../../three/scene/SceneManager'
import { getPartDefinition, MM_TO_WORLD, physicalDescriptorForPart, type PartDefinition } from '../../../data/partCatalog'
import { breadboardTypeForRevision } from '../../../electrical/connectivity/BreadboardTopology'
import { getMechanicalProfile, planFlexibleFootprint, resolveFlexibleFootprint, rotationMatrix } from '../../../electrical/mounting/flexibleGeometry'
import {
  assertNativeClearance, catalogContactId, nativeFlexiblePlacementGeometry, nativeRigidMount,
  nativeRigidPlacementGeometry, nativeWorldUnits, type PlacementGeometry,
} from '../../../electrical/mounting/nativeAssemblyGeometry'
import type { DesignEdit, NativeAssembly, NativeAssemblyPlacement, NativeBoardChoice } from './nativeDesign'
import type { Point3 } from '../../../types/circuit'

const props = defineProps<{
  design: NativeAssembly
  disabled: boolean
  schematics: { id: string; title: string | null }[]
  library?: { schematic: string; boards: NativeBoardChoice[]; instances: string[] }
}>()
const emit = defineEmits<{
  edit: [edit: DesignEdit]
  read: [schematic: string]
  place: [schematic: string, placement: NativeAssemblyPlacement]
}>()
const canvas = ref<HTMLCanvasElement>()
const selected = ref('')
const placement = computed(() => props.design.placements.find(item => item.id === selected.value))
const graphicsError = ref('')
const dragging = ref(false)
const schematic = ref('')
const board = ref('')
const component = ref('')
const mountBoard = ref('')
const anchor = ref('')
const secondContact = ref('')
const turns = ref(0)
const placementError = ref('')
const coordinates = ref<[number, number, number]>([0, 0, 0])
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
const flexiblePackage = computed(() => {
  const part = placement.value && exactPart(placement.value)
  if (!part || part.package.pins.length !== 2) return undefined
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))
  return profile ? { part, profile } : undefined
})
let scene: ReturnType<typeof createSceneManager> | undefined
let observer: ReturnType<typeof observeElementSize> | undefined
let framed = false
type ScreenPoint = { x: number; y: number }
let drag: { pointer: number; item: NativeAssembly['placements'][number]; start: ScreenPoint; origin: Vector3 } | undefined
const zero = new Vector3()

function render() {
  if (!scene) return
  const placements = props.design.placements.map(item => {
    const part = exactPart(item)
    const type = item.board ? breadboardTypeForRevision(item.board.id, item.board.revision) : part?.editorType
    try {
      const support = item.mount && placedBoards.value.find(board => board.id === item.mount!.board)?.board
      const boardType = support && breadboardTypeForRevision(support.id, support.revision)
      const rigid = boardType && item.mount?.mode === 'rigid' ? {
        boardType, contacts: item.mount.contacts.map(binding => ({
          pinId: binding.terminal, contactId: catalogContactId(binding.contact),
        })),
      } : undefined
      return { ...item, type, part, rigid, flexible: part ? flexiblePlacement(item, part) : undefined }
    } catch (error) {
      graphicsError.value = error instanceof Error ? error.message : 'The flexible placement cannot be rendered.'
      return { ...item, type }
    }
  })
  scene.showAssemblyPlacements(placements, selected.value)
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

function checkClearance(instance: string, geometry: PlacementGeometry, board?: string, candidateContacts: readonly string[] = []) {
  const existing = props.design.placements.filter(item => item.id !== instance)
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
    scene = createSceneManager({ renderer, canvas: canvas.value })
    render()
    observer = observeElementSize(canvas.value, (width, height) => {
      scene?.resize(width, height)
      if (!framed && width && height) framed = scene?.fitCircuit() ?? false
    })
  } catch {
    graphicsError.value = 'The 3D viewport requires WebGL. Use the placement list to select an instance.'
  }
})
watch(() => props.design, () => finishDrag())
watch(() => props.disabled, disabled => { if (disabled) finishDrag() })
watch([() => props.design, selected], render)
watch([selected, mountBoard, anchor, secondContact], () => { placementError.value = '' })
onUnmounted(() => {
  finishDrag()
  observer?.disconnect()
  scene?.dispose()
})

function viewportPoint(event: PointerEvent): ScreenPoint | undefined {
  const bounds = canvas.value?.getBoundingClientRect()
  if (bounds) return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}
function beginDrag(event: PointerEvent) {
  if (event.button !== 0 || event.altKey || props.disabled || !scene || drag) return
  const point = viewportPoint(event)
  if (!point) return
  const hit = scene.pickAssemblyPlacement(point.x, point.y)
  const item = props.design.placements.find(placement => placement.id === hit)
  if (!item) return
  selected.value = item.id
  if (!item.movable) return
  drag = {
    pointer: event.pointerId, item, start: point,
    origin: new Vector3(...item.position).multiplyScalar(MM_TO_WORLD),
  }
  scene.lockPointer(true)
  canvas.value?.setPointerCapture(event.pointerId)
}
function translation(event: PointerEvent) {
  if (!drag || drag.pointer !== event.pointerId) return
  const point = viewportPoint(event)
  if (!point || Math.hypot(point.x - drag.start.x, point.y - drag.start.y) <= 4) return
  return scene?.transformTranslation(drag.origin, drag.start, point, 'xz')
}
function previewDrag(event: PointerEvent) {
  if (!drag || drag.pointer !== event.pointerId) return
  const delta = translation(event)
  dragging.value = !!delta
  scene?.previewAssemblyTranslation(drag.item.id, drag.origin, delta ?? zero)
}
function finishDrag(event?: PointerEvent) {
  if (!drag || (event && event.pointerId !== drag.pointer)) return
  const { item, origin, pointer } = drag
  const delta = event?.type === 'pointerup' ? translation(event) : undefined
  drag = undefined
  dragging.value = false
  scene?.previewAssemblyTranslation(item.id, origin, zero)
  scene?.lockPointer(false)
  if (canvas.value?.hasPointerCapture(pointer)) canvas.value.releasePointerCapture(pointer)
  if (delta && !props.disabled) translate(item, millimeters(delta))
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

function move(axis: number, amount: number) {
  if (props.disabled || !placement.value?.movable) return
  const delta_mm: [number, number, number] = [0, 0, 0]
  delta_mm[axis] = amount
  translate(placement.value, delta_mm)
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
    <canvas ref="canvas" aria-label="Assembly placement origins" :class="{ dragging }"
      @pointerdown.capture="beginDrag" @pointermove="previewDrag"
      @pointerup="finishDrag" @pointercancel="finishDrag" @lostpointercapture="finishDrag" />
    <p v-if="graphicsError">{{ graphicsError }}</p>
    <button type="button" :disabled="disabled || !design.placements.length || !!graphicsError" @click="scene?.fitCircuit()">
      Fit assembly
    </button>
    <label>Assembly placement
      <select v-model="selected" aria-label="Assembly placement" :disabled="disabled">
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
canvas { display: block; width: 100%; height: 220px; touch-action: none; }
canvas.dragging { cursor: grabbing; }
</style>
