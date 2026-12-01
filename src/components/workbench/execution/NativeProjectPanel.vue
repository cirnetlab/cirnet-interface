<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { parseDocumentJson } from '../../../domain/document/json'
import { nativeProjectRequest } from '../../../services/api/nativeProject'
import { ApiError } from '../../../services/api/client'
import NativeSchematicEditor from './NativeSchematicEditor.vue'
import NativeAssemblyEditor from './NativeAssemblyEditor.vue'
import NativeMemoryEditor from './NativeMemoryEditor.vue'
import NativeAssemblyWiring from './NativeAssemblyWiring.vue'
import type { DesignEdit, NativeAssembly, NativePhysicalEndpoint, NativeSchematic } from './nativeDesign'

interface Summary {
  project_id: string
  name: string
  manifest_revision: string
  documents: { id: string; kind: string; title: string | null }[]
}
interface NativeDocument {
  manifest_revision: string
  document_revision: string
  resource_revisions: Record<string, string>
  contents: string
  design?: NativeSchematic | NativeAssembly
}

defineProps<{ locked: boolean }>()
const emit = defineEmits<{ projected: [contents: string, name: string]; designChanged: [] }>()
const token = ref(''), projectName = ref(''), projectIdentifier = ref('')
const project = ref<Summary>(), current = ref<NativeDocument>(), documentId = ref('')
const contents = ref(''), registration = ref(''), assembly = ref('')
const busy = ref(false), error = ref(''), status = ref('')
const undo = ref<string[]>([]), redo = ref<string[]>([])
const wiring = ref<CircuitGraphV13>()
const dirty = computed(() => !!current.value && current.value.contents !== contents.value)
const schematic = computed(() => project.value?.documents.some(document => document.id === documentId.value && document.kind === 'schematic'))
const controller = new AbortController()
defineExpose({ dirty })
onBeforeUnmount(() => controller.abort())

async function call<T>(request: object): Promise<T> {
  const credential = token.value.trim()
  if (!/^[a-f0-9]{64}$/.test(credential)) throw new Error('Enter the token printed by the native project helper.')
  try { return await nativeProjectRequest<T>(credential, request, controller.signal) }
  catch (failure) {
    if (failure instanceof ApiError && failure.code === 'NETWORK_ERROR') throw new Error('Cannot reach the local native project helper. Check that it is running for this workbench origin.')
    throw failure
  }
}

async function perform(action: () => Promise<void>) {
  busy.value = true
  error.value = ''
  status.value = ''
  try { await action() }
  catch (failure) {
    if (!controller.signal.aborted) error.value = failure instanceof Error ? failure.message : 'Native project request failed.'
  } finally { busy.value = false }
}

function closeProject() {
  project.value = undefined
  current.value = undefined
  wiring.value = undefined
  documentId.value = ''
  contents.value = ''
  registration.value = ''
  assembly.value = ''
  token.value = ''
  clearHistory()
  emit('designChanged')
}
function openProject(create: boolean) {
  void perform(async () => {
    project.value = await call<Summary>(create
      ? { action: 'create', project_id: projectIdentifier.value.trim(), name: projectName.value.trim() }
      : { action: 'open' })
  })
}
function showDocument(id: string, opened: NativeDocument) {
  wiring.value = undefined
  documentId.value = id
  current.value = opened
  contents.value = opened.contents
}
function readWiring(schematic: string) {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const result = await call<{ graph: string }>({
      action: 'project', schematic, assembly: id, manifest_revision: selected.manifest_revision,
    })
    wiring.value = parseDocumentJson(result.graph, 'structural') as CircuitGraphV13
  })
}
function addPhysicalLink(schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint) {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const result = await call<{ project: Summary; document: NativeDocument }>({
      action: 'add_physical_link', id, schematic, basis: basis(selected), link: { id: 'link-' + crypto.randomUUID(), start, end },
    })
    project.value = result.project
    showDocument(id, result.document)
    undo.value = [...undo.value.slice(-7), selected.contents]
    redo.value = []
    emit('designChanged')
    status.value = 'Native assembly link saved.'
  })
}
async function readDocument(id: string) {
  showDocument(id, await call<NativeDocument>({ action: 'read', id }))
}
function clearHistory() {
  undo.value = []
  redo.value = []
}
function chooseDocument(id: string) {
  void perform(async () => {
    await readDocument(id)
    clearHistory()
  })
}
function basis({ manifest_revision, document_revision, resource_revisions }: NativeDocument) {
  return { manifest_revision, document_revision, resource_revisions }
}
async function writeContents(selected: NativeDocument, bytes: string) {
  project.value = await call<Summary>({ action: 'save', id: documentId.value, ...basis(selected), contents: bytes })
  emit('designChanged')
  await readDocument(documentId.value)
}
function saveDocument() {
  const selected = current.value
  if (!selected) return
  void perform(async () => {
    await writeContents(selected, contents.value)
    clearHistory()
    status.value = 'Native document saved.'
  })
}
function editDesign(edit: DesignEdit) {
  const selected = current.value, id = documentId.value
  if (!selected || dirty.value || busy.value) return
  void perform(async () => {
    const result = await call<{ project: Summary; document: NativeDocument }>({
      action: 'edit_design', id, basis: basis(selected), edit,
    })
    project.value = result.project
    showDocument(id, result.document)
    undo.value = [...undo.value.slice(-7), selected.contents]
    redo.value = []
    emit('designChanged')
    status.value = edit.kind === 'set_memory_bytes' ? 'Native memory image saved.' : 'Native graphical edit saved.'
  })
}
function applyHistory(direction: 'undo' | 'redo') {
  const selected = current.value
  const from = direction === 'undo' ? undo : redo, to = direction === 'undo' ? redo : undo
  const previous = from.value.at(-1)
  if (!selected || previous === undefined || dirty.value || busy.value) return
  void perform(async () => {
    await writeContents(selected, previous)
    from.value = from.value.slice(0, -1)
    to.value = [...to.value, selected.contents]
    status.value = direction === 'undo' ? 'Native edit undone.' : 'Native edit redone.'
  })
}
function register() {
  const selected = project.value
  if (!selected) return
  void perform(async () => {
    project.value = await call<Summary>({
      action: 'register', manifest_revision: selected.manifest_revision,
      documents: parseDocumentJson(registration.value, 'structural'),
    })
    registration.value = ''
    emit('designChanged')
    if (documentId.value) await readDocument(documentId.value)
    clearHistory()
    status.value = 'Native documents registered.'
  })
}
function generate() {
  const selected = current.value
  if (!selected) return
  void perform(async () => {
    const result = await call<{ graph: string }>({
      action: 'project', schematic: documentId.value, assembly: assembly.value || null,
      manifest_revision: selected.manifest_revision, document_revision: selected.document_revision,
    })
    emit('projected', result.graph, documentId.value)
    status.value = 'Projection ready for validation and saving.'
  })
}
function reverseProjection(event: Event) {
  const input = event.target as HTMLInputElement
  const graph = input.files?.[0], selected = current.value
  input.value = ''
  if (!graph || !selected || dirty.value) return
  void perform(async () => {
    if (graph.size > 2_000_000) throw new Error('Projection exceeds the circuit file size limit.')
    project.value = await call<Summary>({
      action: 'import_projection', schematic: documentId.value, manifest_revision: selected.manifest_revision,
      document_revision: selected.document_revision, graph: await graph.text(),
    })
    emit('designChanged')
    await readDocument(documentId.value)
    clearHistory()
    status.value = 'Schematic updated from the projection.'
  })
}
function packageAction(action: 'export_package' | 'verify_package' | 'restore_package') {
  void perform(async () => {
    const result = await call<{ file?: string; directory?: string }>({ action })
    status.value = result.directory ? 'Restored to ' + result.directory : (action === 'export_package' ? 'Exported ' : 'Verified ') + result.file
  })
}
</script>

<template>
  <details>
    <summary>Edit a native project</summary>
    <fieldset :disabled="busy || locked">
      <legend>Local Project Manager</legend>
      <template v-if="!project">
        <label>Project helper token <input v-model="token" type="password" autocomplete="off" spellcheck="false"></label>
        <button type="button" @click="openProject(false)">Open native project</button>
        <label>Native project ID <input v-model="projectIdentifier"></label>
        <label>Native project name <input v-model="projectName"></label>
        <button type="button" :disabled="!projectIdentifier.trim() || !projectName.trim()" @click="openProject(true)">Create native project</button>
      </template>
      <template v-else>
        <p>{{ project.name }}</p>
        <button type="button" :disabled="dirty" @click="closeProject">Close native project</button>
        <details>
          <summary>Register native resources</summary>
          <label>Document entries and contents (JSON)
            <textarea v-model="registration" rows="3" spellcheck="false" />
          </label>
          <button type="button" :disabled="!registration.trim() || dirty" @click="register">Register documents</button>
        </details>
        <label>Native document
          <select aria-label="Native document" :value="documentId" :disabled="dirty"
            @change="chooseDocument(($event.target as HTMLSelectElement).value)">
            <option disabled value="">Select a document</option>
            <option v-for="item in project.documents" :key="item.id" :value="item.id">{{ item.title || item.id }} ({{ item.kind }})</option>
          </select>
        </label>
        <template v-if="current">
          <NativeSchematicEditor v-if="current.design?.kind === 'schematic'" :key="documentId"
            :design="current.design" :disabled="dirty || busy" @edit="editDesign" />
          <NativeAssemblyEditor v-else-if="current.design?.kind === 'assembly'" :key="documentId"
            :design="current.design" :disabled="dirty || busy" @edit="editDesign" />
          <NativeAssemblyWiring v-if="current.design?.kind === 'assembly'" :key="'wiring:' + documentId"
            :schematics="project.documents.filter(item => item.kind === 'schematic')" :disabled="dirty || busy"
            :graph="wiring" @read="readWiring" @add="addPhysicalLink" />
          <NativeMemoryEditor v-if="current.design?.kind === 'schematic' && current.design.memory_instances"
            :key="'memory:' + documentId" :design="current.design" :disabled="dirty || busy" @edit="editDesign" />
          <template v-if="current.design">
            <button type="button" :disabled="dirty || !undo.length" @click="applyHistory('undo')">Undo native edit</button>
            <button type="button" :disabled="dirty || !redo.length" @click="applyHistory('redo')">Redo native edit</button>
          </template>
          <label>Native document contents <textarea v-model="contents" rows="7" spellcheck="false" /></label>
          <button type="button" :disabled="!dirty" @click="saveDocument">Save native document</button>
          <button type="button" :disabled="!dirty" @click="contents = current.contents">Discard local edit</button>
        </template>
        <template v-if="schematic">
          <label>Optional assembly
            <select v-model="assembly" :disabled="dirty" @change="emit('designChanged')">
              <option value="">Schematic only</option>
              <option v-for="item in project.documents.filter(document => document.kind === 'assembly')" :key="item.id" :value="item.id">{{ item.title || item.id }}</option>
            </select>
          </label>
          <button type="button" :disabled="dirty" @click="generate">Generate CircuitGraph 1.3</button>
          <label>Apply CircuitGraph to the native schematic
            <input type="file" accept=".json,application/json" :disabled="dirty" @change="reverseProjection">
          </label>
        </template>
        <details>
          <summary>Native project package</summary>
          <button type="button" :disabled="dirty" @click="packageAction('export_package')">Export .cirpkg</button>
          <button type="button" @click="packageAction('verify_package')">Verify .cirpkg</button>
          <button type="button" @click="packageAction('restore_package')">Restore to new folder</button>
        </details>
      </template>
    </fieldset>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </details>
</template>
