<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useNativeWorkbench } from '../../composables/workbench/useNativeWorkbench'
import { useInstrumentStore } from '../../stores/lab/instrument'
import { supplyControlMaximum } from '../../three/instruments/PowerSupplyModel'
import { SUPPLY_THEME } from '../../data/instrumentVisuals'
const { nativeDocumentId, nativeSchematic, applySchematicEdit } = useNativeWorkbench()
const instrument = useInstrumentStore()
const supplies = computed(() => nativeSchematic.value?.instances?.filter(row =>
  row.library === 'cirnet-standard' && row.component === 'CIRNET-DC-SUPPLY') ?? [])
const selectedId = ref('')
const selected = computed(() => supplies.value.find(row => row.id === selectedId.value) ??
  (supplies.value.length === 1 ? supplies.value[0] : undefined))
const voltage = computed(() => {
  const value = selected.value?.parameters.find(row => row.id === 'voltage' && row.unit === 'volt')?.value
  return Number(value ?? 5)
})
const on = computed(() => !!selected.value && nativeSchematic.value?.initial_controls?.find(row =>
  row.instance === selected.value?.id && row.control === 'state')?.value !== '0')
const current = computed(() => Number(selected.value?.requested_current_limit_ampere ?? 0))
const error = ref(''), voltageDraft = ref<string>(), currentDraft = ref<string>()
const maxVoltage = supplyControlMaximum('voltage_v')
const maxCurrent = supplyControlMaximum('current_limit_a')
watch(voltage, () => { voltageDraft.value = undefined }, {flush:'sync'})
watch(current, () => { currentDraft.value = undefined }, {flush:'sync'})
function resetDrafts() {
  error.value = ''
  voltageDraft.value = undefined
  currentDraft.value = undefined
}
watch([nativeDocumentId, () => instrument.principalId], () => {
  selectedId.value = ''
  resetDrafts()
}, {flush:'sync'})
watch(() => selected.value?.id, resetDrafts, {flush:'sync'})
function toggle() {
  if (!selected.value) return
  applySchematicEdit({ kind: 'set_initial_control', instance: selected.value.id, control: 'state', value: on.value ? '0' : '1' })
}
function changeVoltage(event: Event) {
  if (!selected.value) return
  const input = event.target as HTMLInputElement
  const value = input.value.trim(), numeric = Number(value)
  voltageDraft.value = undefined
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || !Number.isFinite(numeric) || numeric > maxVoltage) {
    error.value = 'Enter a voltage between 0 and ' + maxVoltage + ' V.'
    input.value = String(voltage.value)
    return
  }
  applySchematicEdit({ kind: 'set_component_parameter', instance: selected.value.id, parameter: 'voltage', value, unit: 'volt' })
  error.value = ''
}
function changeCurrent(event: Event) {
  if (!selected.value) return
  const input = event.target as HTMLInputElement
  const value = input.value.trim(), numeric = Number(value)
  currentDraft.value = undefined
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || !Number.isFinite(numeric) || numeric > maxCurrent) {
    error.value = 'Enter a current limit between 0 and ' + maxCurrent + ' A.'
    input.value = String(current.value)
    return
  }
  applySchematicEdit({ kind: 'set_requested_current_limit', instance: selected.value.id, ampere: value })
  error.value = ''
}
</script>
<template>
  <div class="supply-instrument" :style="{ '--supply-voltage': SUPPLY_THEME.voltage, '--supply-current': SUPPLY_THEME.current, '--supply-bezel': SUPPLY_THEME.bezel, '--supply-panel': SUPPLY_THEME.panel }">
    <div class="supply-faceplate">
      <header class="supply-header"><div><strong>net<span>*CIRCUIT</span></strong><small>POWER BENCH SUPPLY</small></div><span class="supply-status">{{ selected ? selected.id : 'NO SUPPLY SELECTED' }}</span></header>
      <div class="supply-front">
        <div class="supply-display" :class="{ 'is-off': !on }" aria-label="Local supply settings; no measured telemetry">
          <template v-if="selected && on"><small>LOCAL SETPOINTS</small><div class="supply-reading"><b>{{ voltage.toFixed(2) }}</b><span>V</span></div><div class="supply-reading current"><b>—</b><span>A</span></div><div class="supply-reading"><b>—</b><span>W</span></div><small>POWER MEASUREMENT UNAVAILABLE</small></template>
          <div v-else class="supply-screen-empty"><strong>{{ selected ? 'DISPLAY OFF' : 'NO SUPPLY SELECTED' }}</strong><span>{{ selected ? 'Voltage retained in the native schematic' : 'Open a native schematic with a supported DC supply' }}</span></div>
        </div>
        <div class="supply-controls">
          <label v-if="supplies.length > 1">Supply
            <select aria-label="Native DC supply" v-model="selectedId">
              <option value="">Select a supply</option>
              <option v-for="supply in supplies" :key="supply.id" :value="supply.id">{{ supply.reference }}</option>
            </select>
          </label>
          <fieldset :disabled="!selected" aria-label="Local supply setpoint controls">
            <legend class="visually-hidden">Local configuration only</legend>
            <div class="supply-control" :style="{ '--knob-angle': (voltage / maxVoltage * 270 - 135) + 'deg' }">
              <strong>Voltage</strong><div class="supply-knob" aria-hidden="true"><i /></div>
              <input type="range" aria-label="Voltage knob" min="0" :max="maxVoltage" step="0.01"
                :value="voltageDraft ?? voltage" @input="voltageDraft=($event.target as HTMLInputElement).value" @change="changeVoltage" />
              <label><span class="visually-hidden">Voltage setpoint</span>
                <input type="number" aria-label="Voltage setpoint" min="0" :max="maxVoltage" step="0.01"
                  :value="voltageDraft ?? (selected ? voltage : '')" @input="voltageDraft=($event.target as HTMLInputElement).value" @change="changeVoltage" />
                <span>V</span>
              </label><small>0 – {{ maxVoltage }} V</small>
            </div>
            <div class="supply-control" :style="{ '--knob-angle': (current / maxCurrent * 270 - 135) + 'deg' }">
              <strong>Current limit</strong><div class="supply-knob" aria-hidden="true"><i /></div>
              <input type="range" aria-label="Current limit knob" min="0" :max="maxCurrent" step="0.01"
                :value="currentDraft ?? current" @input="currentDraft=($event.target as HTMLInputElement).value" @change="changeCurrent" />
              <label><span class="visually-hidden">Requested current limit</span>
                <input type="number" aria-label="Requested current limit" min="0" :max="maxCurrent" step="0.01"
                  :value="currentDraft ?? (selected ? current : '')" @input="currentDraft=($event.target as HTMLInputElement).value" @change="changeCurrent" />
                <span>A</span>
              </label><small>0 – {{ maxCurrent }} A</small>
            </div>
          </fieldset>
        </div>
      </div>
      <div class="supply-connections"><div class="supply-power"><span>POWER</span><button type="button" role="switch" aria-label="Power switch" :aria-checked="on" :disabled="!selected" title="Toggle local supply power state" @click="toggle"><span>I</span><span>O</span></button><small>{{ selected ? (on ? 'ON' : 'OFF') : '—' }}</small></div><div class="supply-terminal"><i aria-hidden="true" /><strong>Vcc</strong><small>Visual terminal</small></div><div class="supply-terminal ground"><i aria-hidden="true" /><strong>Gnd</strong><small>Visual terminal</small></div></div>
      <p v-if="error" role="alert" class="supply-error">{{ error }}</p>
      <footer class="supply-footer"><span>LOCAL SETPOINTS · NO TELEMETRY</span><small>DC simulation uses the saved voltage and power state. The requested current limit is stored with the schematic.</small></footer>
    </div>
  </div>
</template>
<style scoped>
.supply-instrument { container-type: inline-size; min-width: 0; color: #d5e0e5; }
.supply-faceplate { padding: 9px; border: 2px solid #66747c; border-radius: 7px; background: var(--supply-bezel); box-shadow: inset 0 0 0 1px #131b21; }
.supply-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }.supply-header > div { display: grid; gap: 3px; }.supply-header strong { font-size: 13px; }.supply-header strong span { color: #20d4ee; }.supply-header small { font: 9px Consolas, monospace; color: #aebdc6; letter-spacing: .5px; }.supply-status { font: 9px Consolas, monospace; padding: 6px; border: 1px solid #6c7b84; border-radius: 3px; overflow-wrap: anywhere; }
.supply-front { display: grid; grid-template-columns: minmax(0, 1fr) 132px; gap: 12px; }.supply-display { min-width: 0; min-height: 280px; padding: 10px 18px; border: 4px solid #161e23; border-radius: 6px; background: #060b10; box-shadow: 0 0 0 1px #637079; }.supply-display.is-off { background: #000; }.supply-display > small { display: block; color: #6f8c9e; font: 8px Consolas, monospace; letter-spacing: .5px; }.supply-reading { display: flex; align-items: baseline; justify-content: space-between; padding: 12px 0; color: var(--supply-voltage); font: 18px Consolas, monospace; }.supply-reading b { font-size: 46px; font-weight: 400; letter-spacing: 1px; }.supply-reading.current { color: var(--supply-current); }.supply-screen-empty { min-height: 248px; display: flex; flex-direction: column; justify-content: center; gap: 12px; text-align: center; }.supply-screen-empty strong { font: 11px Consolas, monospace; color: #8099a8; }.supply-screen-empty span { font-size: 10px; line-height: 1.7; color: #607c8b; }
.supply-controls { display: grid; align-content: start; gap: 10px; min-width: 0; margin: 0; padding: 8px; border: 1px solid #5d6971; border-radius: 4px; background: var(--supply-panel); }.supply-control { display: grid; justify-items: center; gap: 4px; min-width: 0; }.supply-control strong { font-size: 10px; font-weight: 400; }.supply-control small { font: 8px Consolas, monospace; color: #8fa6b4; }.supply-knob { position: relative; width: 50px; height: 50px; border-radius: 50%; border: 1px solid #7e8e97; padding: 5px; background: repeating-conic-gradient(#7d8e98 0deg 2deg, #1a232b 2deg 18deg); }.supply-knob i { display: block; height: 100%; border: 2px solid #101820; border-radius: 50%; background: radial-gradient(circle at 30% 25%, #52616a, #222c34 75%); transform: rotate(var(--knob-angle)); }.supply-knob i::after { content: ''; display: block; width: 2px; height: 11px; margin: 3px auto; background: #e0e8ec; }.supply-control > input { width: 100%; height: 14px; padding: 0; accent-color: #9baeb9; cursor: ew-resize; }.supply-control label { display: flex; flex-direction: row; align-items: center; gap: 5px; width: 100%; }.supply-control label input { padding: 4px 5px; font: 11px Consolas, monospace; }.supply-control label > span:last-child { font-size: 10px; }
.supply-connections { display: flex; align-items: center; justify-content: space-around; gap: 10px; padding: 10px 0 8px; }.supply-power { display: flex; align-items: center; gap: 7px; font: 9px Consolas, monospace; }.supply-power button { display: flex; flex-direction: column; justify-content: space-around; width: 29px; height: 42px; padding: 3px; border: 3px solid #101820; background: #8d2a23; font-size: 11px; box-shadow: inset 0 2px 2px #eb7064; }.supply-power button[aria-checked=true] { background: #e44335; box-shadow: inset 0 -2px 2px #752017; }.supply-power button:disabled { opacity: .5; }.supply-terminal { display: grid; grid-template-columns: 30px auto; align-items: center; column-gap: 7px; }.supply-terminal i { grid-row: span 2; width: 28px; height: 28px; border: 5px solid #f04c3d; border-radius: 50%; background: #080d12; box-shadow: inset 0 0 0 2px #9eadaf; }.supply-terminal.ground i { border-color: #657079; }.supply-terminal strong { font-size: 11px; }.supply-terminal small { font-size: 8px; color: #91a5b2; }
.supply-footer { display: grid; gap: 5px; padding-top: 8px; border-top: 1px solid #56636c; font: 8px Consolas, monospace; color: #a7bac5; }.supply-footer small { font: 9px/1.5 'Segoe UI', sans-serif; color: #8ca4b3; }.supply-error { margin: 6px 0; font-size: 10px; color: #ffad99; }
@container (max-width: 440px) { .supply-faceplate { padding: 8px; }.supply-front { grid-template-columns: minmax(0, 1fr); gap: 10px; }.supply-display { min-height: 240px; }.supply-screen-empty { min-height: 210px; }.supply-controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }.supply-connections { flex-wrap: wrap; }.supply-terminal small { display: none; } }
</style>
