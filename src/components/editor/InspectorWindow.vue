<script setup lang="ts">
import {onBeforeUnmount, ref, watch} from 'vue'
import {useNativeWorkbench} from '../../composables/workbench/useNativeWorkbench'
import {useStationStore} from '../../stores/lab/station'
import {useInstrumentStore} from '../../stores/lab/instrument'
import {useUiStore} from '../../stores/workbench/ui'
import {useExperimentStore} from '../../stores/lab/experiment'
import {virtualDigitalApi} from '../../services/api/virtualDigital'
import HardwareStatus from '../HardwareStatus.vue'
import LabFeedback from '../lab/LabFeedback.vue'
import InstrumentConfigurationForm from '../instruments/InstrumentConfigurationForm.vue'
import {errorMessage} from '../../services/api/client'
const station=useStationStore(),instrument=useInstrumentStore(),ui=useUiStore(),experiment=useExperimentStore()
const native=useNativeWorkbench()
const validating=ref(false),validationError=ref(''),validationStatus=ref('')
let pendingValidation: AbortController | undefined

function clearValidation() {
  const pending = pendingValidation
  pendingValidation = undefined
  pending?.abort()
  validating.value = false
  validationError.value = validationStatus.value = ''
}

watch(native.referenceSelection, clearValidation, { flush: 'sync' })
onBeforeUnmount(clearValidation)

function select(event:Event) {
  const id=(event.target as HTMLSelectElement).value
  id ? station.selectStation(id) : station.useSimulation()
}
async function validate() {
  if (pendingValidation) return
  const request = new AbortController()
  pendingValidation = request
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])
  validating.value = true
  validationError.value = validationStatus.value = ''
  try {
    const graph = await native.projectReference(signal)
    await virtualDigitalApi.validate(graph, signal)
    if (pendingValidation === request) validationStatus.value = 'The committed native projection is valid.'
  } catch (error) {
    if (pendingValidation === request) validationError.value = errorMessage(error)
  } finally {
    if (pendingValidation === request) {
      pendingValidation = undefined
      validating.value = false
    }
  }
}
</script>
<template>
  <details open class="inspector-section">
    <summary><h2>Circuit</h2></summary>
    <p v-if="native.nativeDocumentId.value">Document {{ native.nativeDocumentId.value }}</p>
    <button class="accent-button" :disabled="!native.referenceAvailable.value || validating" @click="validate">
      {{ validating ? 'Validating…' : 'Validate native projection' }}
    </button>
    <p v-if="validationStatus" role="status">{{ validationStatus }}</p>
    <p v-if="validationError" role="alert">{{ validationError }}</p>
  </details>
  <details open class="inspector-section"><summary><h2>Execution target</h2></summary><label>Mode / station<select :value="station.stationId || ''" @change="select"><option value="">Local simulation</option><option v-if="station.stationId && !station.selected" :value="station.stationId">{{ station.stationId }} · offline</option><option v-for="target in station.stations" :key="target.station_id" :value="target.station_id">{{ target.station_id }} · {{ target.mode }} · {{ target.state }}</option></select></label><div class="target-status"><HardwareStatus /><button :disabled="station.loading" @click="station.refresh()">{{ station.loading ? 'Refreshing…' : 'Refresh' }}</button></div><p v-if="station.error" class="notice error" role="alert">{{ station.error }}</p><p class="window-note">Events: {{ ui.connectionState }}. Local simulation mode does not imply that an execution engine is connected.</p></details>
  <details open class="inspector-section"><summary><h2>Lab execution</h2></summary><button aria-label="Browse assignments" @click="ui.openWindow('assignments')">Assignments</button><button aria-label="Browse history and queue" @click="ui.openWindow('history')">History &amp; Queue</button><label>Assignment<select v-model="experiment.assignmentId" aria-label="Assignment"><option :value="null">No assignment (virtual only)</option><option v-for="assignment in experiment.assignments" :key="assignment.assignment_id" :value="assignment.assignment_id">{{ assignment.title }}</option></select></label><InstrumentConfigurationForm /><LabFeedback /><p v-if="experiment.currentExecution?.queue_position">Queue position {{ experiment.currentExecution.queue_position }}</p><p v-if="experiment.error || experiment.active?.error_code" role="alert" class="notice error">{{ experiment.error || experiment.active?.error_code }}</p><p class="window-note">Physical execution follows safety and station capabilities. Topology differences are feedback.</p></details>
  <section class="inspector-section"><div class="console-heading"><h2>Event console</h2><button @click="instrument.clearConsole()">Clear</button></div><ol class="event-console" aria-label="Event console"><li v-for="entry in instrument.entries" :key="entry.id" :class="entry.level"><time>{{ entry.time }}</time>{{ entry.message }}</li><li v-if="!instrument.entries.length">No events yet.</li></ol></section>
</template>
