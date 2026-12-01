<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import WorkbenchIcon from '../chrome/WorkbenchIcon.vue'
import { fitSchematicCoordinates } from '../schematicLayout'
import type { DesignEdit, NativeComponentVariant, NativeSchematic } from './nativeDesign'

const props = defineProps<{ design: NativeSchematic; variants: NativeComponentVariant[]; disabled: boolean }>()
const emit = defineEmits<{ edit: [edit: DesignEdit]; readCatalog: [] }>()
const sheet = ref('')
const drawing = ref<SVGSVGElement>()
const selection = ref('')
const wireStart = ref('')
const wireEnd = ref('')
const component = ref('')
const reference = ref('')
const controlId = ref('')
const controlWord = ref('')
const dragOffset = ref<[number, number]>([0, 0])
let drag: { pointer: number; matrix: DOMMatrix; origin: DOMPoint; screen: [number, number]; scale: number; symbol: NativeSchematic['symbols'][number] } | undefined
const positionX = ref(0), positionY = ref(0)
const key = (symbol: NativeSchematic['symbols'][number]) => JSON.stringify([symbol.instance, symbol.placement])
const symbols = computed(() => props.design.symbols.filter(symbol => symbol.sheet === sheet.value))
const points = computed(() => props.design.points.filter(point => point.sheet === sheet.value))
const wires = computed(() => props.design.wires.filter(wire => wire.sheet === sheet.value))
const selected = computed(() => symbols.value.find(symbol => key(symbol) === selection.value))
const variantKey = (variant: Pick<NativeComponentVariant, 'library' | 'component' | 'revision' | 'variant'>) =>
  JSON.stringify([variant.library, variant.component, variant.revision, variant.variant])
const selectedVariant = computed(() => props.variants.find(variant => variantKey(variant) === component.value))
const selectedDefinition = computed(() => selected.value
  ? props.variants.find(variant => variantKey(variant) === variantKey(selected.value!))
  : undefined)
const selectedControl = computed(() => selectedDefinition.value?.controls.find(control => control.id === controlId.value))
const validControl = computed(() => {
  const control = selectedControl.value
  const word = controlWord.value.trim()
  return !!control && (word === '' ||
    (/^[a-fA-F0-9]{1,16}$/.test(word) && BigInt('0x' + word) < 2n ** BigInt(control.width)))
})
const canPlace = computed(() => !!selectedVariant.value && !!reference.value.trim() &&
  Number.isSafeInteger(positionX.value) && Number.isSafeInteger(positionY.value))
const fit = computed(() => fitSchematicCoordinates([
  ...symbols.value.map(symbol => symbol.position),
  ...points.value.map(point => point.position),
  ...wires.value.flatMap(wire => wire.bends),
]))
const at = (position: [string, string]) => fit.value.position(position)
const pointPositions = computed(() => new Map(points.value.map(point => [point.id, point.position])))
const wireLines = computed(() => wires.value.flatMap(wire => {
  const start = pointPositions.value.get(wire.start), end = pointPositions.value.get(wire.end)
  if (!start || !end) return []
  return [{ id: wire.id, points: [start, ...wire.bends, end].map(at).join(' ') }]
}))

watch(() => props.design.sheets, sheets => {
  if (!sheets.some(item => item.id === sheet.value)) sheet.value = sheets[0]?.id ?? ''
}, { immediate: true })
watch(sheet, () => { selection.value = wireStart.value = wireEnd.value = '' })
watch(selected, () => { controlId.value = '' })
watch(controlId, id => {
  controlWord.value = props.design.initial_controls?.find(
    row => row.instance === selected.value?.instance && row.control === id,
  )?.value ?? ''
})
watch(points, next => {
  if (!next.some(point => point.id === wireStart.value)) wireStart.value = ''
  if (!next.some(point => point.id === wireEnd.value)) wireEnd.value = ''
})

function move(delta_nm: [number, number]) {
  if (!selected.value || props.disabled) return
  const { instance, placement } = selected.value
  emit('edit', { kind: 'move_symbol', instance, placement, delta_nm })
}

function beginDrag(event: PointerEvent, symbol: NativeSchematic['symbols'][number]) {
  const svg = drawing.value
  if (props.disabled || event.button !== 0 || drag || !svg) return
  const matrix = svg.getScreenCTM()?.inverse()
  if (!matrix) return
  selection.value = key(symbol)
  drag = { pointer: event.pointerId, matrix,
    origin: new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix),
    screen: [event.clientX, event.clientY], scale: fit.value.scale, symbol }
  svg.setPointerCapture(event.pointerId)
}

function pointerOffset(event: PointerEvent, gesture: NonNullable<typeof drag>): [number, number] {
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(gesture.matrix)
  return [point.x - gesture.origin.x, point.y - gesture.origin.y]
}

function previewDrag(event: PointerEvent) {
  if (drag?.pointer === event.pointerId) dragOffset.value = pointerOffset(event, drag)
}

function finishDrag(event: PointerEvent) {
  const gesture = drag
  if (!gesture || gesture.pointer !== event.pointerId) return
  drag = undefined
  dragOffset.value = [0, 0]
  if (event.type !== 'pointerup' || props.disabled ||
      Math.hypot(event.clientX - gesture.screen[0], event.clientY - gesture.screen[1]) < 4) return
  const [dx, dy] = pointerOffset(event, gesture)
  const delta_nm: [number, number] = [Math.round(dx / gesture.scale), Math.round(dy / gesture.scale)]
  if (delta_nm.every(Number.isSafeInteger) && delta_nm.some(Boolean)) {
    emit('edit', { kind: 'move_symbol', instance: gesture.symbol.instance, placement: gesture.symbol.placement, delta_nm })
  }
}

function symbolPosition(symbol: NativeSchematic['symbols'][number]) {
  const [x, y] = at(symbol.position)
  const offset = key(symbol) === selection.value ? dragOffset.value : [0, 0]
  return 'translate(' + [x + offset[0], y + offset[1]].join(' ') + ')'
}

function connect() {
  if (props.disabled || !wireStart.value || !wireEnd.value || wireStart.value === wireEnd.value) return
  emit('edit', { kind: 'connect_points', start: wireStart.value, end: wireEnd.value, wire: 'wire-' + crypto.randomUUID() })
}

function connectPoint(id: string) {
  if (props.disabled) return
  if (!wireStart.value || wireStart.value === id) {
    wireStart.value = wireStart.value === id ? '' : id
    wireEnd.value = ''
    return
  }
  wireEnd.value = id
  connect()
  wireStart.value = wireEnd.value = ''
}

function setInput(pin: string, value: string) {
  if (!selected.value || props.disabled) return
  emit('edit', { kind: 'set_initial_input', instance: selected.value.instance, pin,
    value: value === 'low' || value === 'high' ? value : null })
}

function setControl() {
  if (props.disabled || !selected.value || !selectedControl.value || !validControl.value) return
  const word = controlWord.value.trim()
  emit('edit', { kind: 'set_initial_control', instance: selected.value.instance, control: selectedControl.value.id,
    value: word ? BigInt('0x' + word).toString(16) : null })
}

function place() {
  if (props.disabled || !canPlace.value || !selectedVariant.value) return
  const { library, component, revision, variant } = selectedVariant.value
  emit('edit', {
    kind: 'place_component',
    placement: {
      library, component, revision, variant, instance: 'instance-' + crypto.randomUUID(),
      reference: reference.value.trim(), sheet: sheet.value, position_nm: [positionX.value, positionY.value],
    },
  })
}
</script>

<template>
  <section aria-label="Native schematic">
    <label>Sheet
      <select v-model="sheet">
        <option v-for="item in design.sheets" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </label>
    <svg ref="drawing" class="native-schematic" viewBox="0 0 600 230" aria-label="Schematic drawing"
      @pointermove="previewDrag" @pointerup="finishDrag" @pointercancel="finishDrag" @lostpointercapture="finishDrag">
      <polyline v-for="wire in wireLines" :key="wire.id" class="schematic-link" :points="wire.points" />
      <g v-for="symbol in symbols" :key="key(symbol)" :transform="symbolPosition(symbol)">
        <foreignObject x="-26" y="-15" width="52" height="30">
          <button type="button" class="symbol" :aria-label="symbol.reference + ' (' + symbol.placement + ')'"
            :aria-pressed="selection === key(symbol)" :disabled="disabled"
            @pointerdown="beginDrag($event, symbol)" @click="selection = key(symbol)">
            <WorkbenchIcon name="component" /><span>{{ symbol.reference }}</span>
          </button>
        </foreignObject>
      </g>
      <circle v-for="point in points" :key="point.id" :cx="at(point.position)[0]" :cy="at(point.position)[1]" r="4"
        role="button" :aria-label="'Connection point ' + point.id" :aria-pressed="wireStart === point.id"
        :aria-disabled="disabled" :tabindex="disabled ? -1 : 0"
        @click="connectPoint(point.id)" @keydown.enter.prevent="connectPoint(point.id)"
        @keydown.space.prevent="connectPoint(point.id)">
        <title>{{ point.id }}</title>
      </circle>
    </svg>
    <fieldset :disabled="disabled">
      <legend>Native components</legend>
      <button type="button" @click="emit('readCatalog')">Read linked component variants</button>
      <template v-if="variants.length">
        <label>Native component variant
          <select v-model="component">
            <option value="">Select a component variant</option>
            <option v-for="variant in variants" :key="variantKey(variant)" :value="variantKey(variant)">
              {{ variant.name }} · {{ variant.revision }} · {{ variant.variant }} ({{ variant.library_name }})
            </option>
          </select>
        </label>
        <label>Component reference <input v-model="reference" maxlength="128"></label>
        <label>Symbol X (nm) <input v-model.number="positionX" type="number" step="1"></label>
        <label>Symbol Y (nm) <input v-model.number="positionY" type="number" step="1"></label>
        <button type="button" :disabled="!canPlace" @click="place">Place on sheet</button>
      </template>
      <button type="button" :disabled="!selected" @click="selected && emit('edit', { kind: 'remove_component', instance: selected.instance })">
        Delete component
      </button>
    </fieldset>
    <fieldset v-if="selectedDefinition && (selectedDefinition.inputs.length || selectedDefinition.controls.length)" :disabled="disabled">
      <legend>Initial electrical state for {{ selected?.reference }}</legend>
      <label v-for="pin in selectedDefinition.inputs" :key="pin">Input {{ pin }}
        <select :value="design.initial_inputs?.find(row => row.instance === selected?.instance && row.pin === pin)?.value ?? ''"
          @change="setInput(pin, ($event.target as HTMLSelectElement).value)">
          <option value="">Default</option>
          <option value="low">Low</option>
          <option value="high">High</option>
        </select>
      </label>
      <template v-if="selectedDefinition.controls.length">
        <label>Initial control
          <select v-model="controlId">
            <option value="">Select a control</option>
            <option v-for="control in selectedDefinition.controls" :key="control.id" :value="control.id">{{ control.id }} ({{ control.width }} bits)</option>
          </select>
        </label>
        <label v-if="selectedControl">Initial control value (hex)
          <input v-model="controlWord" maxlength="16" placeholder="Default" spellcheck="false">
        </label>
        <button type="button" :disabled="!validControl" @click="setControl">Save initial control</button>
      </template>
    </fieldset>
    <fieldset :disabled="disabled || !selected">
      <legend>Move symbol by 1 µm</legend>
      <button type="button" @click="move([-1000, 0])">Move left</button>
      <button type="button" @click="move([1000, 0])">Move right</button>
      <button type="button" @click="move([0, -1000])">Move up</button>
      <button type="button" @click="move([0, 1000])">Move down</button>
    </fieldset>
    <fieldset v-if="points.length > 1" :disabled="disabled">
      <legend>Wire connection points</legend>
      <label>Start point
        <select v-model="wireStart">
          <option value="">Select a point</option>
          <option v-for="point in points" :key="point.id" :value="point.id">{{ point.id }}</option>
        </select>
      </label>
      <label>End point
        <select v-model="wireEnd">
          <option value="">Select a point</option>
          <option v-for="point in points" :key="point.id" :value="point.id">{{ point.id }}</option>
        </select>
      </label>
      <button type="button" :disabled="!wireStart || !wireEnd || wireStart === wireEnd" @click="connect">Connect points</button>
    </fieldset>
  </section>
</template>

<style scoped>
.native-schematic { display: block; width: 100%; background: var(--wb-bg); touch-action: none; }
.native-schematic circle { fill: currentColor; cursor: crosshair; }
.native-schematic circle[aria-pressed="true"] { stroke: currentColor; stroke-width: 4px; }
.native-schematic circle[aria-disabled="true"] { pointer-events: none; }
.symbol { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; overflow: hidden; }
.symbol[aria-pressed="true"] { outline: 2px solid currentColor; outline-offset: -2px; }
.symbol svg { width: 13px; flex: none; }
</style>
