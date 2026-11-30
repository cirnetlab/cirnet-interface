<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { parseDocumentJson } from '../../../domain/document/json'
import { nativeProjectRequest } from '../../../services/api/nativeProject'
import { ApiError } from '../../../services/api/client'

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
}

const emit = defineEmits<{ projected: [contents: string, name: string] }>()
const token = ref(''), projectName = ref(''), projectIdentifier = ref('')
const project = ref<Summary>(), current = ref<NativeDocument>(), documentId = ref('')
const contents = ref(''), registration = ref(''), assembly = ref('')
const busy = ref(false), error = ref(''), status = ref('')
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
  documentId.value = ''
  contents.value = ''
  registration.value = ''
  assembly.value = ''
  token.value = ''
}
function openProject(create: boolean) {
  void perform(async () => {
    project.value = await call<Summary>(create
      ? { action: 'create', project_id: projectIdentifier.value.trim(), name: projectName.value.trim() }
      : { action: 'open' })
  })
}
async function readDocument(id: string) {
  const opened = await call<NativeDocument>({ action: 'read', id })
  documentId.value = id
  current.value = opened
  contents.value = opened.contents
}
function saveDocument() {
  const selected = current.value
  if (!selected) return
  void perform(async () => {
    project.value = await call<Summary>({
      action: 'save', id: documentId.value, manifest_revision: selected.manifest_revision,
      document_revision: selected.document_revision, resource_revisions: selected.resource_revisions, contents: contents.value,
    })
    await readDocument(documentId.value)
    status.value = 'Native document saved.'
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
    status.value = 'Native documents registered.'
  })
}
function generate() {
  void perform(async () => {
    const result = await call<{ graph: string }>({ action: 'project', schematic: documentId.value, assembly: assembly.value || null })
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
    await readDocument(documentId.value)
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
    <fieldset :disabled="busy">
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
            @change="perform(() => readDocument(($event.target as HTMLSelectElement).value))">
            <option disabled value="">Select a document</option>
            <option v-for="item in project.documents" :key="item.id" :value="item.id">{{ item.title || item.id }} ({{ item.kind }})</option>
          </select>
        </label>
        <template v-if="current">
          <label>Native document contents <textarea v-model="contents" rows="7" spellcheck="false" /></label>
          <button type="button" :disabled="!dirty" @click="saveDocument">Save native document</button>
          <button type="button" :disabled="!dirty" @click="contents = current.contents">Discard local edit</button>
        </template>
        <template v-if="schematic">
          <label>Optional assembly
            <select v-model="assembly" :disabled="dirty">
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
