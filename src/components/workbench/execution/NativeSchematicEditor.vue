<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import WorkbenchIcon from '../chrome/WorkbenchIcon.vue'
import { fitSchematicCoordinates } from '../schematicLayout'
import { useWorkspaceStore } from '../../../stores/workbench/workspace'
import type { DesignEdit, NativeComponentVariant, NativeSchematic } from './nativeDesign'
import { nativeEditableParameters } from './nativePackageParameters'

const props = defineProps<{ design: NativeSchematic; variants: NativeComponentVariant[]; disabled: boolean; requestedPart?: { type: string } }>()
const emit = defineEmits<{
  edit: [edit: DesignEdit]
  readCatalog: []
  dropCatalog: [type: string, sheet: string, position: [number, number]]
}>()
const sheet = ref('')
const drawing = ref<SVGSVGElement>()
const workspace = useWorkspaceStore()
const wiring = computed(() => workspace.tool === 'wire')
const selection = ref('')
const wireStart = ref('')
const wireEnd = ref('')
const annotationId = ref('')
const annotationDraft = ref('')
const annotationInput = ref<HTMLTextAreaElement>()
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
const annotations = computed(() => props.design.annotations?.filter(annotation => annotation.sheet === sheet.value) ?? [])
const selected = computed(() => symbols.value.find(symbol => key(symbol) === selection.value))
const parameters = computed(() => {
  const instance = props.design.instances?.find(instance => instance.id === selected.value?.instance)
  return instance ? nativeEditableParameters(instance) : []
})
const parameterDrafts = ref(new Map<string, string>())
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
  ...annotations.value.map(annotation => annotation.position),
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
watch(() => props.requestedPart, request => {
  if (request?.type === 'LABEL') { editAnnotation(''); return }
  const variant = props.variants.find(part => part.catalog_type === request?.type)
  if (!variant) return
  component.value = variantKey(variant)
  if (!reference.value || props.design.symbols.some(symbol => symbol.reference === reference.value)) {
    const used = new Set(props.design.symbols.map(symbol => symbol.reference))
    let index = 1
    while (used.has('U' + index)) index++
    reference.value = 'U' + index
  }
}, { immediate: true })
watch(sheet, () => { selection.value = wireStart.value = wireEnd.value = annotationId.value = ''; annotationDraft.value = '' })
watch(wiring, enabled => { if (!enabled) wireStart.value = wireEnd.value = '' })
watch(selected, () => { controlId.value = '' })
watch(() => selected.value?.instance, () => { parameterDrafts.value.clear() })
watch(() => parameters.value.map(row => ({ ...row })), (next, previous) => {
  for (const row of previous) {
    if (!next.some(parameter => parameter.id === row.id && parameter.unit === row.unit && parameter.value === row.value)) {
      parameterDrafts.value.delete(row.id)
    }
  }
})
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
function editAnnotation(id: string) {
  const annotation = annotations.value.find(item => item.id === id)
  annotationId.value = id
  annotationDraft.value = annotation?.text ?? ''
  annotationInput.value?.focus()
}
function saveAnnotation() {
  if (!sheet.value || props.disabled || !annotationDraft.value.trim()) return
  const annotation = annotations.value.find(item => item.id === annotationId.value)
  const position_nm = annotation ? annotation.position.map(Number) as [number, number] : [positionX.value, positionY.value] as [number, number]
  if (!position_nm.every(Number.isSafeInteger)) return
  const id = annotation?.id ?? 'note-' + crypto.randomUUID()
  emit('edit', { kind: 'set_annotation', id, sheet: sheet.value, position_nm, text: annotationDraft.value })
  annotationId.value = id
}

function draftParameter(id: string, event: Event) {
  const input = event.target as HTMLInputElement
  parameterDrafts.value.set(id, input.value)
  input.setCustomValidity('')
}

function changeParameter(parameter: { id: string; unit: string; value: string }, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value.trim()
  if (!selected.value || props.disabled) return
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
    input.setCustomValidity('Enter a finite decimal value.')
    input.reportValidity()
    return
  }
  if (value !== parameter.value) emit('edit', {
    kind: 'set_component_parameter', instance: selected.value.instance, parameter: parameter.id, unit: parameter.unit, value,
  })
}

function beginDrag(event: PointerEvent, symbol: NativeSchematic['symbols'][number]) {
  const svg = drawing.value
  if (props.disabled || wiring.value || event.button !== 0 || drag || !svg) return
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
  if (props.disabled || !wiring.value) return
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

function dropComponent(event: DragEvent) {
  const type = event.dataTransfer?.getData('application/x-cirnet-component')
  if (!type || props.disabled || !sheet.value) return
  const matrix = drawing.value?.getScreenCTM()?.inverse()
  if (!matrix) return
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
  const origin = at(['0', '0'])
  const position: [number, number] = [
    Math.round((point.x - origin[0]) / fit.value.scale),
    Math.round((point.y - origin[1]) / fit.value.scale),
  ]
  if (position.every(Number.isSafeInteger)) emit('dropCatalog', type, sheet.value, position)
}
</script>

<template>
  <section id="workbench-view-schematic" aria-label="Native schematic" tabindex="-1">
    <label>Sheet
      <select v-model="sheet">
        <option v-for="item in design.sheets" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </label>
    <svg ref="drawing" class="native-schematic" :class="{ wiring }" viewBox="0 0 600 230" aria-label="Schematic drawing"
      @dragover.prevent @drop.prevent="dropComponent"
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
        :role="wiring ? 'button' : undefined" :aria-label="'Connection point ' + point.id" :aria-pressed="wireStart === point.id"
        :aria-disabled="disabled || !wiring" :tabindex="disabled || !wiring ? -1 : 0"
        @click="connectPoint(point.id)" @keydown.enter.prevent="connectPoint(point.id)"
        @keydown.space.prevent="connectPoint(point.id)">
        <title>{{ point.id }}</title>
      </circle>
      <text v-for="annotation in annotations" :key="annotation.id"
        :x="at(annotation.position)[0]" :y="at(annotation.position)[1]" class="native-annotation"
        @click="editAnnotation(annotation.id)">
        <tspan v-for="(line, index) in annotation.text.split('\n')" :key="index"
          :x="at(annotation.position)[0]" :dy="index ? '1.2em' : 0">{{ line }}</tspan>
      </text>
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
    <fieldset :disabled="disabled">
      <legend>Sheet annotations</legend>
      <label>Annotation
        <select :value="annotationId" @change="editAnnotation(($event.target as HTMLSelectElement).value)">
          <option value="">New annotation</option>
          <option v-for="annotation in annotations" :key="annotation.id" :value="annotation.id">{{ annotation.text.split('\n')[0] }}</option>
        </select>
      </label>
      <label>Annotation text <textarea ref="annotationInput" v-model="annotationDraft" rows="3" /></label>
      <button type="button" :disabled="!annotationDraft.trim()" @click="saveAnnotation">Save annotation</button>
      <button type="button" :disabled="!annotationId" @click="emit('edit', { kind: 'remove_annotation', id: annotationId }); editAnnotation('')">Delete annotation</button>
    </fieldset>
    <fieldset v-if="parameters.length" :key="selected?.instance" :disabled="disabled">
      <legend>Electrical properties for {{ selected?.reference }}</legend>
      <label v-for="parameter in parameters" :key="parameter.id">
        {{ parameter.id }} ({{ parameter.unit }})
        <input :value="parameterDrafts.get(parameter.id) ?? parameter.value" inputmode="decimal" @input="draftParameter(parameter.id, $event)"
          @change="changeParameter(parameter, $event)">
      </label>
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
.native-schematic {
  display: block;
  width: 100%;
  block-size: max(12rem, calc(100cqb - 3rem));
  background: var(--cedl-white);
  touch-action: none;
}
.native-schematic circle { fill: currentColor; pointer-events: none; }
.native-schematic.wiring circle { pointer-events: auto; cursor: crosshair; }
.native-schematic circle[aria-pressed="true"] { stroke: currentColor; stroke-width: 4px; }
.native-schematic circle[aria-disabled="true"] { pointer-events: none; }
.native-annotation { fill: currentColor; font-size: 12px; cursor: pointer; }
.symbol {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
  color: var(--cedl-blue);
  border-color: var(--cedl-line);
  background: var(--cedl-panel);
}
.symbol:hover:not(:disabled) { background: var(--cedl-hover); }
.symbol[aria-pressed="true"] { outline: 2px solid currentColor; outline-offset: -2px; }
.symbol svg { width: 13px; flex: none; }
</style>
