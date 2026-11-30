<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import WorkbenchIcon from '../chrome/WorkbenchIcon.vue'
import { fitSchematicCoordinates } from '../schematicLayout'
import type { DesignEdit, NativeSchematic } from './nativeDesign'

const props = defineProps<{ design: NativeSchematic; disabled: boolean }>()
const emit = defineEmits<{ edit: [edit: DesignEdit] }>()
const sheet = ref('')
const selection = ref('')
const wireStart = ref('')
const wireEnd = ref('')
const key = (symbol: NativeSchematic['symbols'][number]) => JSON.stringify([symbol.instance, symbol.placement])
const symbols = computed(() => props.design.symbols.filter(symbol => symbol.sheet === sheet.value))
const points = computed(() => props.design.points.filter(point => point.sheet === sheet.value))
const wires = computed(() => props.design.wires.filter(wire => wire.sheet === sheet.value))
const selected = computed(() => symbols.value.find(symbol => key(symbol) === selection.value))
const fit = computed(() => fitSchematicCoordinates([
  ...symbols.value.map(symbol => symbol.position),
  ...points.value.map(point => point.position),
  ...wires.value.flatMap(wire => wire.bends),
]))
const pointPositions = computed(() => new Map(points.value.map(point => [point.id, point.position])))
const wireLines = computed(() => wires.value.flatMap(wire => {
  const start = pointPositions.value.get(wire.start), end = pointPositions.value.get(wire.end)
  if (!start || !end) return []
  return [{ id: wire.id, points: [start, ...wire.bends, end].map(fit.value).join(' ') }]
}))

watch(() => props.design.sheets, sheets => {
  if (!sheets.some(item => item.id === sheet.value)) sheet.value = sheets[0]?.id ?? ''
}, { immediate: true })
watch(sheet, () => { selection.value = wireStart.value = wireEnd.value = '' })
watch(points, next => {
  if (!next.some(point => point.id === wireStart.value)) wireStart.value = ''
  if (!next.some(point => point.id === wireEnd.value)) wireEnd.value = ''
})

function move(delta_nm: [number, number]) {
  if (!selected.value || props.disabled) return
  const { instance, placement } = selected.value
  emit('edit', { kind: 'move_symbol', instance, placement, delta_nm })
}

function connect() {
  if (props.disabled || !wireStart.value || !wireEnd.value || wireStart.value === wireEnd.value) return
  emit('edit', { kind: 'connect_points', start: wireStart.value, end: wireEnd.value, wire: 'wire-' + crypto.randomUUID() })
}
</script>

<template>
  <section aria-label="Native schematic">
    <label>Sheet
      <select v-model="sheet">
        <option v-for="item in design.sheets" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    </label>
    <svg class="native-schematic" viewBox="0 0 600 230" aria-label="Schematic drawing">
      <polyline v-for="wire in wireLines" :key="wire.id" class="schematic-link" :points="wire.points" />
      <g v-for="symbol in symbols" :key="key(symbol)" :transform="'translate(' + fit(symbol.position).join(' ') + ')'">
        <foreignObject x="-26" y="-15" width="52" height="30">
          <button type="button" class="symbol" :aria-label="symbol.reference + ' (' + symbol.placement + ')'"
            :aria-pressed="selection === key(symbol)" :disabled="disabled" @click="selection = key(symbol)">
            <WorkbenchIcon name="component" /><span>{{ symbol.reference }}</span>
          </button>
        </foreignObject>
      </g>
      <circle v-for="point in points" :key="point.id" :cx="fit(point.position)[0]" :cy="fit(point.position)[1]" r="2.5">
        <title>{{ point.id }}</title>
      </circle>
    </svg>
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
.native-schematic { display: block; width: 100%; background: var(--wb-bg); }
.native-schematic circle { fill: currentColor; pointer-events: none; }
.symbol { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; overflow: hidden; }
.symbol[aria-pressed="true"] { outline: 2px solid currentColor; outline-offset: -2px; }
.symbol svg { width: 13px; flex: none; }
</style>
