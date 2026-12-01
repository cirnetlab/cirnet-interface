<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { useNativeWorkbench } from '../../../composables/workbench/useNativeWorkbench'
import { parseDocumentJson } from '../../../domain/document/json'
import { nativeProjectRequest } from '../../../services/api/nativeProject'
import { ApiError } from '../../../services/api/client'
import { discardNativeDraft, keepNativeDraft, readNativeDraft } from '../../../services/recovery/nativeDrafts'
import NativeSchematicEditor from './NativeSchematicEditor.vue'
import NativeAssemblyEditor from './NativeAssemblyEditor.vue'
import NativeMemoryEditor from './NativeMemoryEditor.vue'
import NativeAssemblyWiring from './NativeAssemblyWiring.vue'
import type { DesignEdit, NativeAssembly, NativeAssemblyPlacement, NativeBoardChoice, NativeComponentVariant, NativePhysicalEndpoint, NativeSchematic } from './nativeDesign'

interface Summary {
  project_id: string
  name: string
  manifest_revision: string
  standard_library_available?: boolean
  recovery_scope?: string
  documents: { id: string; kind: string; title: string | null; links: { relationship: string; target: string }[] }[]
}
interface NativeDocument {
  manifest_revision: string
  document_revision: string
  resource_revisions: Record<string, string>
  contents: string
  design?: NativeSchematic | NativeAssembly
}

defineProps<{ locked: boolean; expanded?: boolean }>()
const emit = defineEmits<{ projected: [contents: string, name: string]; designChanged: [] }>()
const token = ref(''), projectName = ref(''), projectIdentifier = ref('')
const project = ref<Summary>(), current = ref<NativeDocument>(), documentId = ref('')
const contents = ref(''), registration = ref(''), assembly = ref('')
const newLibraryId = ref(''), newLibraryName = ref(''), chosenLibrary = ref('')
const busy = ref(false), error = ref(''), status = ref('')
const recoveryScope = ref('')
const recoveryError = ref('')
const recoveryDraft = ref<Awaited<ReturnType<typeof readNativeDraft>>>()
const recoveryWritten = ref(false)
const undo = ref<string[]>([]), redo = ref<string[]>([])
const wiring = ref<CircuitGraphV13>()
const placementLibrary = ref<{ schematic: string; boards: NativeBoardChoice[]; instances: string[] }>()
const variants = ref<NativeComponentVariant[]>([])
const dirty = computed(() => !!current.value && current.value.contents !== contents.value)
const currentEntry = computed(() => project.value?.documents.find(document => document.id === documentId.value))
const libraries = computed(() => project.value?.documents.filter(document => document.kind === 'library') ?? [])
const libraryAlreadyLinked = computed(() => currentEntry.value?.links.some(
  link => link.relationship === 'library' && link.target === chosenLibrary.value,
) ?? false)
const schematic = computed(() => project.value?.documents.some(document => document.id === documentId.value && document.kind === 'schematic'))
const controller = new AbortController()
const workbench = useNativeWorkbench()
const projectionOwner = Symbol()
defineExpose({ dirty, busy })
watch([project, documentId, current, assembly, token, dirty], () => {
  const selected = current.value
  const source = selected && schematic.value && !dirty.value ? {
    token: token.value.trim(), schematic: documentId.value, assembly: assembly.value || null,
    manifestRevision: selected.manifest_revision, documentRevision: selected.document_revision,
  } : undefined
  workbench.selectReferenceSource(projectionOwner, source)
}, { flush: 'sync' })
onBeforeUnmount(() => {
  controller.abort()
  workbench.selectReferenceSource(projectionOwner, undefined)
})

async function call<T>(request: object): Promise<T> {
  const credential = token.value.trim()
  if (!/^[a-f0-9]{64}$/.test(credential)) throw new Error('Enter the token printed by the native project helper.')
  try { return await nativeProjectRequest<T>(credential, request, controller.signal) }
  catch (failure) {
    if (failure instanceof ApiError && failure.code === 'NETWORK_ERROR') throw new Error('Cannot reach the local native project helper. Check that it is running for this workbench origin.')
    throw failure
  }
}

async function perform(action: () => Promise<unknown>) {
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
  newLibraryId.value = newLibraryName.value = chosenLibrary.value = ''
  recoveryScope.value = ''
  recoveryDraft.value = undefined
  recoveryError.value = ''
  clearHistory()
  emit('designChanged')
}
function openProject(create: boolean) {
  void perform(async () => {
    project.value = await call<Summary>(create
      ? { action: 'create', project_id: projectIdentifier.value.trim(), name: projectName.value.trim() }
      : { action: 'open' })
    recoveryScope.value = project.value.recovery_scope
      ? project.value.recovery_scope + ':' + project.value.project_id : ''
  })
}
function showDocument(id: string, opened: NativeDocument) {
  if (documentId.value !== id) placementLibrary.value = undefined
  wiring.value = undefined
  documentId.value = id
  current.value = opened
  contents.value = opened.contents
  recoveryWritten.value = false
}
function readAssemblyPlacements(schematic: string) {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const catalog = await call<{ boards: NativeBoardChoice[] }>({ action: 'read_catalog', id, basis: basis(selected) })
    const projection = await call<{ graph: string }>({
      action: 'project', schematic, assembly: id, manifest_revision: selected.manifest_revision,
    })
    const graph = parseDocumentJson(projection.graph, 'structural') as CircuitGraphV13
    const placed = new Set(graph.physical?.instances.map(part => part.schematic_instance))
    placementLibrary.value = { schematic, boards: catalog.boards,
      instances: graph.instances.filter(part => !placed.has(part.id)).map(part => part.id) }
  })
}
function placeInAssembly(schematic: string, placement: NativeAssemblyPlacement) {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const result = await call<{ project: Summary; document: NativeDocument }>({
      action: 'place_assembly', id, schematic, basis: basis(selected), placement,
    })
    project.value = result.project
    showDocument(id, result.document)
    placementLibrary.value = undefined
    undo.value = [...undo.value.slice(-7), selected.contents]
    redo.value = []
    emit('designChanged')
    status.value = placement.kind === 'rigid_mount' || placement.kind === 'flexible_mount'
      ? 'Board mount saved.' : 'Native assembly placement saved.'
  })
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
  recoveryDraft.value = undefined
  recoveryError.value = ''
  if (!recoveryScope.value) return
  try {
    const stored = await readNativeDraft(recoveryScope.value, id)
    if (stored && stored.contents === current.value?.contents) {
      await discardNativeDraft(recoveryScope.value, id, stored.documentRevision, stored.contents)
      return
    }
    recoveryDraft.value = stored
  } catch (failure) { reportRecoveryError(failure) }
}
function reportRecoveryError(failure: unknown) {
  recoveryError.value = failure instanceof Error ? failure.message : 'Native recovery is unavailable.'
}
function keepDraft(text: string) {
  recoveryWritten.value = false
  const selected = current.value, scope = recoveryScope.value, id = documentId.value
  if (!selected || !scope || !id || text === selected.contents) return
  void keepNativeDraft(scope, id, selected.document_revision, text)
    .then(() => {
      if (current.value !== selected || documentId.value !== id || contents.value !== text) return
      recoveryWritten.value = true
      recoveryError.value = ''
    })
    .catch(reportRecoveryError)
}
function restoreDraft() {
  const draft = recoveryDraft.value
  if (!draft || draft.documentRevision !== current.value?.document_revision) return
  contents.value = draft.contents
  recoveryDraft.value = undefined
  recoveryWritten.value = true
}
async function removeDraft() {
  const selected = current.value, scope = recoveryScope.value, id = documentId.value
  if (!selected || !scope || !id) return true
  const draft = recoveryDraft.value
  try {
    await discardNativeDraft(scope, id, draft?.documentRevision ?? selected.document_revision, draft?.contents ?? contents.value)
    recoveryDraft.value = undefined
    recoveryError.value = ''
    return true
  } catch (failure) {
    reportRecoveryError(failure)
    return false
  }
}
function discardLocalEdit() {
  if (!current.value) return
  void perform(async () => {
    if (await removeDraft()) contents.value = current.value?.contents ?? ''
  })
}
function clearHistory() {
  undo.value = []
  redo.value = []
}
function chooseDocument(id: string) {
  void perform(async () => {
    await readDocument(id)
    variants.value = []
    chosenLibrary.value = ''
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
    const saved = contents.value, scope = recoveryScope.value, id = documentId.value
    await writeContents(selected, saved)
    if (scope) {
      try { await discardNativeDraft(scope, id, selected.document_revision, saved) }
      catch (failure) { reportRecoveryError(failure) }
    }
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
function readCatalog() {
  const selected = current.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const catalog = await call<{ variants: NativeComponentVariant[] }>({
      action: 'read_catalog', id: documentId.value, basis: basis(selected),
    })
    variants.value = catalog.variants
    status.value = variants.value.length ? 'Linked component variants loaded.' : 'This schematic has no linked component variants.'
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
function initializeStandard() {
  const selected = project.value
  if (!selected?.standard_library_available) return
  void perform(async () => {
    project.value = await call<Summary>({
      action: 'initialize_standard', manifest_revision: selected.manifest_revision,
    })
    await readDocument('schematic')
    clearHistory()
    emit('designChanged')
    status.value = 'Standard library, schematic and assembly are ready.'
  })
}

function createLibrary() {
  const currentProject = project.value
  const id = newLibraryId.value.trim(), name = newLibraryName.value.trim()
  if (!currentProject || busy.value || dirty.value || !id || !name) return
  void perform(async () => {
    project.value = await call<Summary>({ action: 'create_library', id, name, manifest_revision: currentProject.manifest_revision })
    await readDocument(id)
    variants.value = []
    clearHistory()
    newLibraryId.value = newLibraryName.value = ''
    emit('designChanged')
    status.value = 'Native library created.'
  })
}

function removeLibrary() {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value || currentEntry.value?.kind !== 'library') return
  void perform(async () => {
    project.value = await call<Summary>({ action: 'remove_library', id, basis: basis(selected) })
    current.value = undefined
    contents.value = documentId.value = ''
    chosenLibrary.value = ''
    clearHistory()
    emit('designChanged')
    status.value = 'Native library removed from the project.'
  })
}

function linkLibrary() {
  const selected = current.value, id = documentId.value, library = chosenLibrary.value
  if (!selected || busy.value || dirty.value || !library) return
  const attach = !libraryAlreadyLinked.value
  void perform(async () => {
    project.value = await call<Summary>({ action: 'link_library', id, library, attach, basis: basis(selected) })
    await readDocument(id)
    variants.value = []
    placementLibrary.value = undefined
    clearHistory()
    emit('designChanged')
    status.value = attach ? 'Native library linked.' : 'Native library link removed.'
  })
}
function generate() {
  const selected = current.value
  if (!selected) return
  void perform(async () => {
    const graph = await workbench.projectReference(controller.signal)
    emit('projected', JSON.stringify(graph), documentId.value)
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
  <details :open="expanded">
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
        <button v-if="project.standard_library_available" type="button" :disabled="busy" @click="initializeStandard">
          Initialize standard workspace
        </button>
        <details>
          <summary>Register native resources</summary>
          <label>Document entries and contents (JSON)
            <textarea v-model="registration" rows="3" spellcheck="false" />
          </label>
          <button type="button" :disabled="!registration.trim() || dirty" @click="register">Register documents</button>
        </details>
        <details>
          <summary>Native libraries</summary>
          <label>New library ID <input v-model="newLibraryId" maxlength="128"></label>
          <label>New library name <input v-model="newLibraryName" maxlength="128"></label>
          <button type="button" :disabled="dirty || !newLibraryId.trim() || !newLibraryName.trim()"
            @click="createLibrary">Create native library</button>
        </details>
        <label>Native document
          <select aria-label="Native document" :value="documentId" :disabled="dirty"
            @change="chooseDocument(($event.target as HTMLSelectElement).value)">
            <option disabled value="">Select a document</option>
            <option v-for="item in project.documents" :key="item.id" :value="item.id">{{ item.title || item.id }} ({{ item.kind }})</option>
          </select>
        </label>
        <template v-if="current">
          <fieldset v-if="current.design && libraries.length" :disabled="dirty">
            <legend>Library references</legend>
            <label>Native library reference
              <select v-model="chosenLibrary">
                <option value="">Select a library</option>
                <option v-for="library in libraries" :key="library.id" :value="library.id">{{ library.title || library.id }}</option>
              </select>
            </label>
            <button type="button" :disabled="!chosenLibrary" @click="linkLibrary">
              {{ libraryAlreadyLinked ? 'Unlink native library' : 'Link native library' }}
            </button>
          </fieldset>
          <NativeSchematicEditor v-if="current.design?.kind === 'schematic'" :key="documentId"
            :design="current.design" :variants="variants" :disabled="dirty || busy"
            @read-catalog="readCatalog" @edit="editDesign" />
          <NativeAssemblyEditor v-else-if="current.design?.kind === 'assembly'" :key="documentId"
            :design="current.design" :disabled="dirty || busy"
            :schematics="project.documents.filter(document => document.kind === 'schematic')" :library="placementLibrary"
            @edit="editDesign" @read="readAssemblyPlacements" @place="placeInAssembly" />
          <NativeAssemblyWiring v-if="current.design?.kind === 'assembly'" :key="'wiring:' + documentId"
            :schematics="project.documents.filter(item => item.kind === 'schematic')" :disabled="dirty || busy"
            :graph="wiring" @read="readWiring" @add="addPhysicalLink"
            @remove="link => editDesign({ kind: 'remove_physical_link', link })" />
          <NativeMemoryEditor v-if="current.design?.kind === 'schematic' && current.design.memory_instances"
            :key="'memory:' + documentId" :design="current.design" :disabled="dirty || busy" @edit="editDesign" />
          <template v-if="current.design">
            <button type="button" :disabled="dirty || !undo.length" @click="applyHistory('undo')">Undo native edit</button>
            <button type="button" :disabled="dirty || !redo.length" @click="applyHistory('redo')">Redo native edit</button>
          </template>
          <template v-if="recoveryDraft && !dirty">
            <button type="button" v-if="recoveryDraft.documentRevision === current.document_revision" @click="restoreDraft">
              Restore native draft
            </button>
            <label v-else>Recovery draft from an earlier revision
              <textarea readonly :value="recoveryDraft.contents" rows="4" spellcheck="false" />
            </label>
            <button type="button" @click="perform(removeDraft)">Discard recovery draft</button>
          </template>
          <label>Native document contents
            <textarea v-model="contents" rows="7" spellcheck="false" @input="keepDraft(($event.target as HTMLTextAreaElement).value)" />
          </label>
          <p v-if="dirty && recoveryWritten">Recovery copy saved in this browser.</p>
          <button type="button" :disabled="!dirty" @click="saveDocument">Save native document</button>
          <button type="button" :disabled="!dirty" @click="discardLocalEdit">Discard local edit</button>
          <button v-if="currentEntry?.kind === 'library'" type="button" :disabled="dirty" @click="removeLibrary">Remove native library from project</button>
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
    <p v-if="recoveryError" role="alert">{{ recoveryError }}</p>
  </details>
</template>
