<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { parseDocumentJson } from '../../../domain/document/json'
import { errorMessage } from '../../../services/api/client'
import { virtualAssemblyPreviewAvailable, virtualCircuitUpdateAvailable, virtualDigitalApi } from '../../../services/api/virtualDigital'
import { useAuthStore } from '../../../stores/auth'
import { useProjectStore } from '../../../stores/documents/projects'
import { useExperimentStore } from '../../../stores/lab/experiment'
import { useStationStore } from '../../../stores/lab/station'
import { canStationExecute } from '../../../types/station'
import type { ExperimentInput } from '../../../types/experiment'
import { useNativeWorkbench } from '../../../composables/workbench/useNativeWorkbench'
import { projectsApi } from '../../../services/api/projects'

const MAX_CIRCUIT_FILE_BYTES = 2_000_000

const auth = useAuthStore(), projects = useProjectStore(), station = useStationStore(), experiments = useExperimentStore()
const dialog = ref<HTMLDialogElement>()
const projectionInput = ref<HTMLInputElement>()
const projection = ref<string>()
const native = useNativeWorkbench()
const projectId = ref(''), documentId = ref(''), stationId = ref('')
const name = ref(''), signals = ref(''), duration = ref(100), vectors = ref('')
const maxEvents = ref<number | ''>('')
const maxCaptureEvents = 1_000_000
const file = ref<File>(), error = ref<string>(), busy = ref(false), cursor = ref<string | null>(null)
const physicalPreview = ref<Awaited<ReturnType<typeof virtualDigitalApi.preview>>>()
const records = ref<Awaited<ReturnType<typeof virtualDigitalApi.list>>['items']>([])
const targets = computed(() => station.stations.filter(item => item.mode === 'simulation' && canStationExecute(item)))
const target = computed(() => targets.value.find(item => item.station_id === stationId.value) ?? targets.value[0])
const selected = computed(() => records.value.find(record => record.documentId === documentId.value))
const maxEventsValid = computed(() => !signals.value.trim() || maxEvents.value === '' ||
  (Number.isInteger(maxEvents.value) && maxEvents.value >= 1 && maxEvents.value <= maxCaptureEvents))
const canRun = computed(() => selected.value && target.value && station.eventsConnected &&
  maxEventsValid.value && !experiments.busy && !busy.value)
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
  projection.value = undefined
  physicalPreview.value = undefined
  name.value = ''
  signals.value = ''
  duration.value = 100
  maxEvents.value = ''
  vectors.value = ''
  if (projectionInput.value) projectionInput.value.value = ''
  if (dialog.value?.open) dialog.value.close()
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
    if (!append && page.items.some(item => item.documentId === native.savedCircuit.value?.documentId)) {
      documentId.value = native.savedCircuit.value!.documentId
    }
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
    await experiments.loadAssignments()
    if (!signal.aborted) projectId.value = projects.selectedProjectId ?? projects.projects[0]?.project_id ?? ''
  })
}

function chooseFile(event: Event) {
  projection.value = undefined
  file.value = (event.target as HTMLInputElement).files?.[0]
  name.value = file.value?.name.replace(/\.json$/i, '') ?? ''
}

function useProjection(contents: string, id: string) {
  file.value = undefined
  if (projectionInput.value) projectionInput.value.value = ''
  projection.value = contents
  name.value = id
}

async function prepareProjection() {
  await submit(async signal => {
    const graph = await native.projectReference(signal)
    if (!signal.aborted) useProjection(JSON.stringify(graph), native.nativeDocumentId.value ?? graph.circuit_id)
  })
}

async function selectRevision() {
  const record = selected.value
  if (!record) return
  await submit(async signal => {
    const snapshot = await projectsApi.getCircuit(record.documentId, signal)
    if (!signal.aborted && selected.value === record) {
      native.selectSavedCircuit({ documentId: snapshot.document_id, revision: snapshot.revision, graph: snapshot.graph })
    }
  })
}

watch(projection, () => { physicalPreview.value = undefined })
async function previewAssembly() {
  const bytes = projection.value
  if (!bytes) return
  await submit(async signal => {
    const graph = parseDocumentJson(bytes, 'structural')
    const preview = await virtualDigitalApi.preview(graph, signal)
    if (!signal.aborted && bytes === projection.value) physicalPreview.value = preview
  })
}

async function importProjection(update: boolean) {
  const selection = file.value, generated = projection.value, label = name.value.trim(), project = projectId.value
  const base = selected.value
  if ((!selection && !generated) || !label || !project || (update && !base)) return
  await submit(async signal => {
    if ((selection?.size ?? 0) > MAX_CIRCUIT_FILE_BYTES) throw new Error('Projection exceeds the circuit file size limit.')
    const text = generated ?? new TextDecoder('utf-8', { fatal: true }).decode(await selection!.arrayBuffer())
    if (new TextEncoder().encode(text).length > MAX_CIRCUIT_FILE_BYTES) throw new Error('Projection exceeds the circuit file size limit.')
    const graph = parseDocumentJson(text, 'structural') as CircuitGraphV13
    if (signal.aborted) return
    await virtualDigitalApi.validate(graph, signal)
    const saved = update && base
      ? await virtualDigitalApi.updateCircuit(base, label, graph, signal)
      : await virtualDigitalApi.createCircuit(project, label, graph, signal)
    if (signal.aborted) return
    records.value = [saved, ...records.value.filter(record => record.documentId !== saved.documentId)]
    documentId.value = saved.documentId
    native.selectSavedCircuit({ documentId: saved.documentId, revision: saved.revision, graph })
    file.value = undefined
    projection.value = undefined
    name.value = ''
    if (projectionInput.value) projectionInput.value.value = ''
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
      ...(experiments.assignmentId ? { assignment_id: experiments.assignmentId } : {}),
      ...(items.length ? { capture_config: {
        signals: items, duration_ns: duration.value,
        ...(maxEvents.value === '' ? {} : { max_events: maxEvents.value }),
      } } : {}),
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
    aria-labelledby="virtual-digital-heading" @cancel.prevent="close()">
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
      <legend>Save a CircuitGraph 1.3 projection</legend>
      <button type="button" :disabled="!native.referenceAvailable.value" @click="prepareProjection">Use open native project</button>
      <label>Projection file <input ref="projectionInput" type="file" accept=".json,application/json" @change="chooseFile"></label>
      <label>Circuit name <input v-model="name" maxlength="128"></label>
      <button type="button" :disabled="(!file && !projection) || !name.trim()" @click="importProjection(false)">Validate and save projection</button>
      <button v-if="virtualCircuitUpdateAvailable" type="button"
        :disabled="(!file && !projection) || !name.trim() || !selected" @click="importProjection(true)">
        Update selected revision
      </button>
    </fieldset>
    <button v-if="virtualAssemblyPreviewAvailable && projection" type="button" :disabled="busy" @click="previewAssembly">Preview projected circuit</button>
    <section v-if="physicalPreview" aria-label="Simulation preview">
      <ul>
        <li v-for="(result, instance) in physicalPreview.device_states" :key="instance">{{ instance }} {{ result.state }}</li>
      </ul>
      <p v-for="diagnostic in physicalPreview.diagnostics" :key="diagnostic">{{ diagnostic }}</p>
    </section>
    <label>
      Saved circuit revision
      <select v-model="documentId" :disabled="busy || !records.length" @change="selectRevision">
        <option value="">Select a circuit</option>
        <option v-for="record in records" :key="record.documentId" :value="record.documentId">{{ record.name }} (revision {{ record.revision }})</option>
      </select>
    </label>
    <button v-if="projectId" type="button" :disabled="busy" @click="loadRecords()">Refresh saved revisions</button>
    <button v-if="cursor" type="button" :disabled="busy" @click="loadRecords(true)">More circuits</button>
    <label>
      Virtual station
      <select :value="target?.station_id ?? ''" :disabled="busy || !targets.length"
        @change="stationId = ($event.target as HTMLSelectElement).value">
        <option v-if="!targets.length" value="">No compatible station</option>
        <option v-for="item in targets" :key="item.station_id" :value="item.station_id">{{ item.station_id }}</option>
      </select>
    </label>
    <label>
      Assignment
      <select v-model="experiments.assignmentId" :disabled="busy">
        <option :value="null">No assignment</option>
        <option v-for="assignment in experiments.assignments" :key="assignment.assignment_id" :value="assignment.assignment_id">
          {{ assignment.title }}
        </option>
      </select>
    </label>
    <fieldset :disabled="busy">
      <legend>Capture and stimuli</legend>
      <label>Signal names (comma-separated) <input v-model="signals"></label>
      <label>Duration (ns) <input v-model.number="duration" type="number" min="1"></label>
      <label>Maximum digital events <input v-model.number="maxEvents" type="number" min="1" :max="maxCaptureEvents"
        :disabled="!signals.trim()" :aria-invalid="!maxEventsValid"
        :aria-describedby="!maxEventsValid ? 'virtual-digital-event-limit' : undefined"></label>
      <p v-if="!maxEventsValid" id="virtual-digital-event-limit">Enter a whole number between 1 and 1,000,000.</p>
      <label>Test vectors (JSON) <textarea v-model="vectors" rows="3" /></label>
      <p>Capture trigger is unavailable for Virtual Digital.</p>
    </fieldset>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="virtual-digital-actions">
      <button type="button" :disabled="!canRun" @click="run">Run saved circuit</button>
      <button v-if="experiments.canStop" type="button" @click="experiments.stop()">Stop</button>
      <button type="button" @click="close()">Close</button>
    </div>
  </dialog>
</template>

<style scoped>
.virtual-digital { width: min(34rem, 96vw); max-height: 90vh; overflow: auto; padding: 1rem; }
.virtual-digital label { display: grid; gap: .25rem; margin-block: .5rem; }
.virtual-digital fieldset { margin-block: .75rem; }
.virtual-digital-actions { display: flex; gap: .5rem; }
</style>
