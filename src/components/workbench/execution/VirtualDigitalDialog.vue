<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { MAX_CIRCUIT_FILE_BYTES } from '../../../domain/document/circuitFile'
import { parseDocumentJson } from '../../../domain/document/json'
import { errorMessage } from '../../../services/api/client'
import { virtualDigitalApi } from '../../../services/api/virtualDigital'
import { useAuthStore } from '../../../stores/auth'
import { useProjectStore } from '../../../stores/documents/projects'
import { useExperimentStore } from '../../../stores/lab/experiment'
import { useStationStore } from '../../../stores/lab/station'
import { canStationExecute } from '../../../types/station'
import type { ExperimentInput } from '../../../types/experiment'

const auth = useAuthStore(), projects = useProjectStore(), station = useStationStore(), experiments = useExperimentStore()
const dialog = ref<HTMLDialogElement>()
const projectId = ref(''), documentId = ref(''), stationId = ref('')
const name = ref(''), signals = ref(''), duration = ref(100), vectors = ref('')
const file = ref<File>(), error = ref<string>(), busy = ref(false), cursor = ref<string | null>(null)
const records = ref<Awaited<ReturnType<typeof virtualDigitalApi.list>>['items']>([])
const targets = computed(() => station.stations.filter(item => item.mode === 'simulation' && canStationExecute(item)))
const target = computed(() => targets.value.find(item => item.station_id === stationId.value) ?? targets.value[0])
const selected = computed(() => records.value.find(record => record.documentId === documentId.value))
const canRun = computed(() => selected.value && target.value && station.eventsConnected && !experiments.busy && !busy.value)
let request = new AbortController()

function resetRequest() {
  request.abort()
  request = new AbortController()
  busy.value = false
  error.value = undefined
}
function close() {
  resetRequest()
  projectId.value = ''
  records.value = []
  documentId.value = ''
  cursor.value = null
  file.value = undefined
  name.value = ''
  signals.value = ''
  duration.value = 100
  vectors.value = ''
  dialog.value?.close()
}
watch(() => auth.connectionEpoch, close)
onBeforeUnmount(() => request.abort())

async function submit(action: (signal: AbortSignal) => Promise<void>) {
  const signal = request.signal
  busy.value = true
  error.value = undefined
  try { await action(signal) }
  catch (failure) { if (!signal.aborted) error.value = errorMessage(failure) }
  finally { if (!signal.aborted) busy.value = false }
}

async function loadRecords(append = false) {
  await submit(async signal => {
    const page = await virtualDigitalApi.list(projectId.value, append ? cursor.value : null, signal)
    if (signal.aborted) return
    records.value = append ? [...records.value, ...page.items] : page.items
    cursor.value = page.next
  })
}

watch(projectId, id => {
  resetRequest()
  records.value = []
  documentId.value = ''
  cursor.value = null
  if (id) void loadRecords()
})

async function open() {
  dialog.value?.showModal()
  await submit(async signal => {
    await projects.loadProjects()
    if (!signal.aborted) projectId.value = projects.selectedProjectId ?? projects.projects[0]?.project_id ?? ''
  })
}

function chooseFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  name.value = file.value?.name.replace(/\.json$/i, '') ?? ''
}

async function importProjection() {
  const selection = file.value, label = name.value.trim(), project = projectId.value
  if (!selection || !label || !project) return
  await submit(async signal => {
    if (selection.size > MAX_CIRCUIT_FILE_BYTES) throw new Error('Projection exceeds the circuit file size limit.')
    const graph = parseDocumentJson(new TextDecoder('utf-8', { fatal: true }).decode(await selection.arrayBuffer()), 'structural')
    if (signal.aborted) return
    await virtualDigitalApi.validate(graph, signal)
    const saved = await virtualDigitalApi.createCircuit(project, label, graph, signal)
    if (signal.aborted) return
    records.value = [saved, ...records.value]
    documentId.value = saved.documentId
    file.value = undefined
    name.value = ''
  })
}

async function run() {
  const circuit = selected.value, selectedStation = target.value
  if (!canRun.value || !circuit || !selectedStation) return
  await submit(async () => {
    const items = signals.value.split(',').map(item => item.trim()).filter(Boolean)
    const body: ExperimentInput = {
      station_id: selectedStation.station_id,
      circuit_document_id: circuit.documentId,
      circuit_revision: circuit.revision,
      ...(items.length ? { capture_config: { signals: items, duration_ns: duration.value } } : {}),
      ...(vectors.value.trim() ? { test_vectors: parseDocumentJson(vectors.value, 'structural') as ExperimentInput['test_vectors'] } : {}),
    }
    if (await experiments.runVirtualDocument(selectedStation, body)) close()
    else if (experiments.error) error.value = experiments.error
  })
}
</script>

<template>
  <button type="button" :disabled="!auth.principal" @click="open">Virtual Digital</button>
  <dialog ref="dialog" class="overlay-modal overlay-surface overlay-controls virtual-digital"
    aria-labelledby="virtual-digital-heading" @cancel.prevent="close">
    <h2 id="virtual-digital-heading">Virtual Digital</h2>
    <label>
      Remote project
      <select v-model="projectId" :disabled="busy">
        <option value="">Select a project</option>
        <option v-for="project in projects.projects" :key="project.project_id" :value="project.project_id">{{ project.name }}</option>
      </select>
    </label>
    <p v-if="!busy && !projects.projects.length">Create a Remote project in the Projects window to store a projection.</p>
    <fieldset :disabled="!projectId || busy">
      <legend>Import a CircuitGraph 1.3 projection</legend>
      <label>Projection file <input type="file" accept=".json,application/json" @change="chooseFile"></label>
      <label>Circuit name <input v-model="name" maxlength="128"></label>
      <button type="button" :disabled="!file || !name.trim()" @click="importProjection">Validate and save projection</button>
    </fieldset>
    <label>
      Saved circuit revision
      <select v-model="documentId" :disabled="busy || !records.length">
        <option value="">Select a circuit</option>
        <option v-for="record in records" :key="record.documentId" :value="record.documentId">{{ record.name }} (revision {{ record.revision }})</option>
      </select>
    </label>
    <button v-if="cursor" type="button" :disabled="busy" @click="loadRecords(true)">More circuits</button>
    <label>
      Virtual station
      <select :value="target?.station_id ?? ''" :disabled="busy || !targets.length"
        @change="stationId = ($event.target as HTMLSelectElement).value">
        <option v-if="!targets.length" value="">No compatible station</option>
        <option v-for="item in targets" :key="item.station_id" :value="item.station_id">{{ item.station_id }}</option>
      </select>
    </label>
    <fieldset :disabled="busy">
      <legend>Capture and stimuli</legend>
      <label>Signal names (comma-separated) <input v-model="signals"></label>
      <label>Duration (ns) <input v-model.number="duration" type="number" min="1"></label>
      <label>Test vectors (JSON) <textarea v-model="vectors" rows="3" /></label>
    </fieldset>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="virtual-digital-actions">
      <button type="button" :disabled="!canRun" @click="run">Run saved circuit</button>
      <button v-if="experiments.canStop" type="button" @click="experiments.stop()">Stop</button>
      <button type="button" @click="close">Close</button>
    </div>
  </dialog>
</template>

<style scoped>
.virtual-digital { width: min(34rem, 96vw); max-height: 90vh; overflow: auto; padding: 1rem; }
.virtual-digital label { display: grid; gap: .25rem; margin-block: .5rem; }
.virtual-digital fieldset { margin-block: .75rem; }
.virtual-digital-actions { display: flex; gap: .5rem; }
</style>
