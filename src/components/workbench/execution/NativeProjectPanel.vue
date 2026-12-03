<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import type { WorkbenchViewport } from '../../../config/workbenchViewport'
import { useNativeWorkbench } from '../../../composables/workbench/useNativeWorkbench'
import { useAuthStore } from '../../../stores/auth'
import { useUiStore } from '../../../stores/workbench/ui'
import { parseDocumentJson } from '../../../domain/document/json'
import { nativeProjectRequest } from '../../../services/api/nativeProject'
import { ApiError } from '../../../services/api/client'
import { discardNativeDraft, keepNativeDraft, readNativeDraft } from '../../../services/recovery/nativeDrafts'
import NativeSchematicEditor from './NativeSchematicEditor.vue'
import NativeAssemblyEditor from './NativeAssemblyEditor.vue'
import NativeMemoryEditor from './NativeMemoryEditor.vue'
import NativeAssemblyWiring from './NativeAssemblyWiring.vue'
import type { BenchInstrument, DesignEdit, NativeAssembly, NativeAssemblyPlacement, NativeBoardChoice, NativeComponentVariant, NativeJumperRoute, NativePhysicalEndpoint, NativeSchematic } from './nativeDesign'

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

const props = defineProps<{ locked: boolean; main?: boolean }>()
const emit = defineEmits<{ projected: [contents: string, name: string]; designChanged: [] }>()
const activeToken = ref(''), projectName = ref(''), projectIdentifier = ref('')
const pendingToken = ref('')
const projectIntent = ref<'new' | 'open' | null>(null)
const sessionVersion = ref(0)
const tokenInput = ref<HTMLInputElement>(), newNameInput = ref<HTMLInputElement>(), importInput = ref<HTMLInputElement>()
const assemblyEditor = ref<InstanceType<typeof NativeAssemblyEditor>>()
const panel = ref<HTMLDetailsElement>()
const project = ref<Summary>(), current = ref<NativeDocument>(), documentId = ref('')
const contents = ref(''), registration = ref(''), assembly = ref('')
const lastSchematic = ref('')
const lastAssembly = ref('')
const newLibraryId = ref(''), newLibraryName = ref(''), chosenLibrary = ref('')
const busy = ref(false), error = ref(''), status = ref('')
const recoveryScope = ref('')
const recoveryError = ref('')
const recoveryDraft = ref<Awaited<ReturnType<typeof readNativeDraft>>>()
const recoveryWritten = ref(false)
type HistoryChange = { id: string; contents: string } | { id: string; resources: Record<string, string> }
type HistoryEntry = HistoryChange & { view: string }
type BatchResult = { project: Summary; document: NativeDocument; history: Record<string, string> }
const undo = ref<HistoryEntry[]>([]), redo = ref<HistoryEntry[]>([])
const linkedDrawing = ref<NativeDocument>()
const wiring = ref<CircuitGraphV13>()
const placementLibrary = ref<{ schematic: string; boards: NativeBoardChoice[]; instances: string[] }>()
const variants = ref<NativeComponentVariant[]>([])
const requestedPart = ref<{ type: string }>()
const requestedAssemblyPart = ref<{ type: BenchInstrument | 'LABEL' }>()
const dirty = computed(() => !!current.value && current.value.contents !== contents.value)
const design = computed(() => current.value?.design)
const visibleEditor = computed(() => design.value?.kind === 'assembly' ? '3d' :
  design.value?.kind === 'schematic' ? 'schematic' : null)
const canShowAssembly = computed(() => !props.locked && !!project.value?.documents.some(entry => entry.kind === 'assembly'))
const canShowSchematic = computed(() => !props.locked && !!project.value?.documents.some(entry => entry.kind === 'schematic'))
const editingDisabled = computed(() => dirty.value || busy.value || props.locked)
const currentEntry = computed(() => project.value?.documents.find(document => document.id === documentId.value))
const libraries = computed(() => project.value?.documents.filter(document => document.kind === 'library') ?? [])
const libraryAlreadyLinked = computed(() => currentEntry.value?.links.some(
  link => link.relationship === 'library' && link.target === chosenLibrary.value,
) ?? false)
const schematic = computed(() => project.value?.documents.some(document => document.id === documentId.value && document.kind === 'schematic'))
const assemblySchematic = computed(() => currentEntry.value?.links.find(link => link.relationship === 'reference' &&
  project.value?.documents.some(candidate => candidate.kind === 'schematic' && candidate.id === link.target))?.target ?? '')
const controller = new AbortController()
const workbench = useNativeWorkbench()
const auth = useAuthStore()
const ui = useUiStore()
const projectionOwner = Symbol()
let projectionRead = 0
const canSave = computed(() => dirty.value && !busy.value)
const canUndo = computed(() => !editingDisabled.value && undo.value.at(-1)?.view === documentId.value)
const canRedo = computed(() => !editingDisabled.value && redo.value.at(-1)?.view === documentId.value)
const canExport = computed(() => !!project.value && !dirty.value && !busy.value)
const canImport = computed(() => !!schematic.value && !dirty.value && !busy.value)
const viewport = computed<WorkbenchViewport | undefined>(() => current.value?.design?.kind === 'assembly' && assemblyEditor.value?.navigationAvailable ? {
  fit: () => { assemblyEditor.value?.fit() },
  zoomIn: () => { assemblyEditor.value?.zoomIn() },
  zoomOut: () => { assemblyEditor.value?.zoomOut() },
  focus: () => { assemblyEditor.value?.focus() },
  hasContent: current.value.design.placements.length > 0,
} : undefined)
defineExpose({
  dirty, busy, canSave, canUndo, canRedo, canExport, canImport, viewport,
  locked: computed(() => props.locked),
  visibleEditor, canShowAssembly, canShowSchematic, editingDisabled,
  projectName: computed(() => project.value?.name ?? ''), documentId,
  documents: computed(() => project.value?.documents ?? []),
  openFile, openProjectForm, newProject, saveDocument, chooseDocument, showView, chooseCatalogPart,
  importProjection: () => importInput.value?.click(),
  exportPackage: () => packageAction('export_package'),
  restorePackage: () => packageAction('restore_package'),
  undoEdit: () => applyHistory('undo'), redoEdit: () => applyHistory('redo'),
})
watch([documentId, current, activeToken, dirty, () => props.locked], () => { projectionRead++ }, { flush: 'sync' })
watch([project, documentId, current, assembly, lastSchematic, activeToken, dirty, linkedDrawing], () => {
  const selected = current.value
  const drawingId = schematic.value ? documentId.value :
    selected?.design?.kind === 'assembly' ? assemblySchematic.value || lastSchematic.value : ''
  const drawingRevision = selected?.resource_revisions[drawingId]
  const assemblyId = selected?.design?.kind === 'assembly' ? documentId.value : assembly.value || null
  const source = selected && drawingRevision && !dirty.value ? {
    token: activeToken.value, schematic: drawingId, assembly: assemblyId,
    projectId: project.value?.project_id,
    assemblyRevision: assemblyId ? selected.resource_revisions[assemblyId] : undefined,
    manifestRevision: selected.manifest_revision, documentRevision: drawingRevision,
  } : undefined
  workbench.selectReferenceSource(projectionOwner, source)
  if (props.main) {
    const drawing = selected?.design?.kind === 'schematic' ? selected.design : linkedDrawing.value?.design
    const available = !dirty.value && drawing?.kind === 'schematic' ? drawing : undefined
    const edit = schematic.value ? editDesign : editLinkedDrawing
    workbench.setSchematic(drawingId || undefined, available, available ? edit : undefined)
  }
}, { flush: 'sync' })
watch([current, assemblySchematic, activeToken], async ([selected, drawingId], _, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  linkedDrawing.value = undefined
  if (selected?.design?.kind !== 'assembly' || !drawingId) return
  try {
    const drawing = await call<NativeDocument>({ action: 'read', id: drawingId })
    if (!stale && drawing.manifest_revision === selected.manifest_revision &&
        drawing.document_revision === selected.resource_revisions[drawingId]) linkedDrawing.value = drawing
  } catch (failure) {
    if (!stale && !controller.signal.aborted) {
      error.value = failure instanceof Error ? failure.message : 'The linked schematic could not be opened.'
    }
  }
})
onBeforeUnmount(() => {
  controller.abort()
  workbench.selectReferenceSource(projectionOwner, undefined)
  if (props.main) workbench.setSchematic(undefined, undefined)
})

async function call<T>(request: object, credential = activeToken.value): Promise<T> {
  if (!/^[a-f0-9]{64}$/.test(credential)) throw new Error('Enter the token printed by the native project helper.')
  try { return await nativeProjectRequest<T>(credential, request, controller.signal) }
  catch (failure) {
    if (failure instanceof ApiError && failure.code === 'NETWORK_ERROR') throw new Error('Cannot reach the local native project helper. Check that it is running for this workbench origin.')
    throw failure
  }
}

async function perform(action: () => Promise<unknown>) {
  if (busy.value || props.locked) return
  busy.value = true
  error.value = ''
  status.value = ''
  try { await action() }
  catch (failure) {
    if (!controller.signal.aborted) error.value = failure instanceof Error ? failure.message : 'Native project request failed.'
  } finally { busy.value = false }
}

function openManager() {
  if (panel.value) panel.value.open = true
}

function openFile() {
  openManager()
  void nextTick(() => (tokenInput.value ?? panel.value?.querySelector('summary'))?.focus())
}

function openProjectForm() {
  if (editingDisabled.value) { openFile(); return }
  projectIntent.value = 'open'
  openFile()
}

function newProject() {
  if (editingDisabled.value) return
  projectIntent.value = 'new'
  openManager()
  void nextTick(() => newNameInput.value?.focus())
}

function cancelProjectTransition() {
  projectIntent.value = null
  pendingToken.value = projectIdentifier.value = projectName.value = ''
  error.value = ''
}

function showView(kind: 'assembly' | 'schematic', focus = false) {
  if (dirty.value) {
    status.value = 'Save or discard the local edit before switching views.'
    return
  }
  if (editingDisabled.value) return
  if (!project.value) return
  const remembered = kind === 'assembly' ? lastAssembly.value : lastSchematic.value
  const available = project.value.documents.filter(entry => entry.kind === kind)
  const target = available.find(entry => entry.id === documentId.value) ??
    available.find(entry => entry.id === remembered) ?? available[0]
  if (!target) {
    status.value = kind === 'assembly' ? 'This project has no 3D assembly.' : 'This project has no schematic.'
    return
  }
  if (target.id !== documentId.value) chooseDocument(target.id, focus)
  else if (focus) focusEditor()
}

function focusEditor() {
  void nextTick(() => {
    if (design.value?.kind === 'assembly') assemblyEditor.value?.focus()
    else document.getElementById('workbench-view-schematic')?.focus()
  })
}

function chooseCatalogPart(type: string) {
  if (editingDisabled.value) return
  if (type === 'JUMPER') { showView('assembly'); return }
  if (type === 'OSCILLOSCOPE' || type === 'GENERATOR' || type === 'LABEL' && current.value?.design?.kind === 'assembly') {
    const id = current.value?.design?.kind === 'assembly' ? documentId.value :
      project.value?.documents.find(row => row.kind === 'assembly')?.id
    if (!id) { openFile(); return }
    void perform(async () => {
      if (id !== documentId.value) await readDocument(id)
      requestedAssemblyPart.value = { type }
      void nextTick(() => assemblyEditor.value?.focus())
    })
    return
  }
  const id = schematic.value ? documentId.value : project.value?.documents.find(row => row.kind === 'schematic')?.id
  if (!id) { openFile(); return }
  void perform(async () => {
    if (id !== documentId.value) {
      await readDocument(id)
    }
    if (type === 'LABEL') { requestedPart.value = { type }; return }
    const selected = current.value!
    variants.value = (await call<{ variants: NativeComponentVariant[] }>({ action: 'read_catalog', id, basis: basis(selected) })).variants
    requestedPart.value = { type }
    if (!variants.value.some(part => part.catalog_type === type)) error.value = 'The component is unavailable in the linked native libraries.'
  })
}

function clearProject() {
  sessionVersion.value++
  project.value = undefined
  requestedAssemblyPart.value = undefined
  current.value = undefined
  wiring.value = undefined
  placementLibrary.value = undefined
  linkedDrawing.value = undefined
  documentId.value = ''
  contents.value = ''
  registration.value = ''
  assembly.value = ''
  lastSchematic.value = ''
  lastAssembly.value = ''
  variants.value = []
  requestedPart.value = undefined
  newLibraryId.value = newLibraryName.value = chosenLibrary.value = ''
  recoveryScope.value = ''
  recoveryDraft.value = undefined
  recoveryWritten.value = false
  recoveryError.value = ''
  clearHistory()
  emit('designChanged')
}
function closeProject() {
  if (editingDisabled.value) return
  clearProject()
  activeToken.value = ''
  cancelProjectTransition()
}
function openProject(create: boolean) {
  if (editingDisabled.value) return
  const credential = pendingToken.value.trim()
  void perform(async () => {
    let opened = await call<Summary>(create
      ? { action: 'create', project_id: projectIdentifier.value.trim(), name: projectName.value.trim() }
      : { action: 'open' }, credential)
    if (project.value && credential === activeToken.value && opened.project_id === project.value.project_id &&
        opened.manifest_revision === project.value.manifest_revision) {
      cancelProjectTransition()
      return
    }
    // Finish preparing a replacement workspace while the active session remains usable.
    if (project.value && opened.standard_library_available && !opened.documents.length) {
      opened = await call<Summary>({
        action: 'initialize_standard', manifest_revision: opened.manifest_revision,
      }, credential)
    }
    const preferred = ui.activeEditor === '3d' ? 'assembly' : 'schematic'
    const entry = opened.documents.find(document => document.kind === preferred) ??
      opened.documents.find(document => document.kind === 'assembly' || document.kind === 'schematic')
    const first = entry && await call<NativeDocument>({ action: 'read', id: entry.id }, credential)
    if (first && ((first.design && first.design.kind !== entry?.kind) || first.manifest_revision !== opened.manifest_revision)) {
      throw new Error('The project changed while opening its design. Open the project again.')
    }
    if (controller.signal.aborted || props.locked || dirty.value) return
    clearProject()
    activeToken.value = credential
    cancelProjectTransition()
    project.value = opened
    recoveryScope.value = opened.recovery_scope
      ? JSON.stringify([auth.principal?.principal_id ?? null, opened.recovery_scope, opened.project_id]) : ''
    if (entry && first) {
      showDocument(entry.id, first)
      await refreshRecoveryDraft(entry.id)
    }
  })
}
function showDocument(id: string, opened: NativeDocument) {
  if (documentId.value !== id) placementLibrary.value = undefined
  wiring.value = undefined
  documentId.value = id
  current.value = opened
  if (props.main && opened.design) ui.selectEditor(opened.design.kind === 'assembly' ? '3d' : 'schematic')
  if (opened.design?.kind === 'schematic') lastSchematic.value = id
  if (opened.design?.kind === 'assembly') lastAssembly.value = id
  if (opened.design?.kind === 'assembly' && !lastSchematic.value) {
    const entry = project.value?.documents.find(row => row.id === id)
    const link = entry?.links.find(row => row.relationship === 'reference' &&
      project.value?.documents.some(doc => doc.id === row.target && doc.kind === 'schematic'))
    lastSchematic.value = link?.target ?? ''
  }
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
    const catalog = placementLibrary.value
    const result = await call<{ project: Summary; document: NativeDocument }>({
      action: 'place_assembly', id, schematic, basis: basis(selected), placement,
    })
    project.value = result.project
    showDocument(id, result.document)
    if (catalog?.schematic === schematic &&
        Object.entries(selected.resource_revisions).every(([resource, revision]) =>
          resource === id || result.document.resource_revisions[resource] === revision)) {
      placementLibrary.value = placement.kind === 'component'
        ? { ...catalog, instances: catalog.instances.filter(instance => instance !== placement.schematic_instance) }
        : catalog
    } else placementLibrary.value = undefined
    recordEdit(id, selected.contents)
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
function addPhysicalLink(schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint, route?: NativeJumperRoute, replaceJumper?: string) {
  const selected = current.value, id = documentId.value
  if (!selected || busy.value || dirty.value) return
  void perform(async () => {
    const result = await call<{ project: Summary; document: NativeDocument }>({
      action: 'add_physical_link', id, schematic, basis: basis(selected), link: { id: replaceJumper ?? 'link-' + crypto.randomUUID(), start, end },
      route, replace_jumper: replaceJumper,
    })
    project.value = result.project
    showDocument(id, result.document)
    recordEdit(id, selected.contents)
    emit('designChanged')
    status.value = replaceJumper ? 'Native jumper moved.' : 'Native assembly link saved.'
  })
}
async function readDocument(id: string) {
  const opened = await call<NativeDocument>({ action: 'read', id })
  const kind = project.value?.documents.find(entry => entry.id === id)?.kind
  if (opened.design && opened.design.kind !== kind) {
    throw new Error('The helper did not return the selected design.')
  }
  if (project.value?.manifest_revision !== opened.manifest_revision) clearHistory()
  showDocument(id, opened)
  await refreshRecoveryDraft(id)
}
watch(() => auth.nativeDraftTransferRevision, () => { void refreshRecoveryDraft(documentId.value) })
async function refreshRecoveryDraft(id: string) {
  const scope = recoveryScope.value, selected = current.value
  recoveryDraft.value = undefined
  recoveryError.value = ''
  if (!scope || !selected || !id) return
  const stillSelected = () => !controller.signal.aborted && scope === recoveryScope.value && selected === current.value
  try {
    const stored = await readNativeDraft(scope, id)
    if (!stillSelected()) return
    if (stored && stored.contents === selected.contents) {
      await discardNativeDraft(scope, id, stored.documentRevision, stored.contents)
      return
    }
    recoveryDraft.value = stored
  } catch (failure) { if (stillSelected()) reportRecoveryError(failure) }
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
function recordHistory(entry: HistoryChange) {
  undo.value = [...undo.value.slice(-7), { ...entry, view: documentId.value }]
  redo.value = []
}
function recordEdit(id: string, contents: string) { recordHistory({ id, contents }) }
function chooseDocument(id: string, focus = false) {
  if (editingDisabled.value || id === documentId.value) return
  void perform(async () => {
    await readDocument(id)
    variants.value = []
    chosenLibrary.value = ''
    if (focus) focusEditor()
  })
}
function selectDocument(select: HTMLSelectElement) {
  const target = select.value
  // The select reflects the last acknowledged document, even on a failed load.
  select.value = documentId.value
  chooseDocument(target)
}
function basis({ manifest_revision, document_revision, resource_revisions }: NativeDocument) {
  return { manifest_revision, document_revision, resource_revisions }
}
async function writeContents(id: string, selected: NativeDocument, bytes: string) {
  project.value = await call<Summary>({ action: 'save', id, ...basis(selected), contents: bytes })
  emit('designChanged')
  await readDocument(documentId.value)
}
function saveDocument() {
  const selected = current.value
  if (!selected) return
  void perform(async () => {
    const saved = contents.value, scope = recoveryScope.value, id = documentId.value
    await writeContents(id, selected, saved)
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
  void perform(() => writeDesign(id, selected, edit))
}
function editLinkedDrawing(edit: DesignEdit) {
  const selected = linkedDrawing.value, id = assemblySchematic.value
  if (!selected || !id || dirty.value || busy.value || selected.manifest_revision !== current.value?.manifest_revision) return
  void perform(() => writeDesign(id, selected, edit))
}
function replaceCapacitor(instance: string, revision: string, mount?: Extract<NativeAssemblyPlacement, { kind: 'flexible_mount' }>) {
  const selected = current.value, id = documentId.value, schematic = assemblySchematic.value
  if (!selected || selected.design?.kind !== 'assembly' || !schematic || dirty.value || busy.value) return
  void perform(async () => {
    const result = await call<BatchResult>({ action: 'replace_capacitor', id, schematic,
      basis: basis(selected), instance, revision, mount })
    project.value = result.project
    showDocument(id, result.document)
    recordHistory({ id, resources: result.history })
    emit('designChanged')
    status.value = 'Native capacitor replaced.'
  })
}
async function writeDesign(id: string, selected: NativeDocument, edit: DesignEdit) {
  const result = await call<{ project: Summary; document: NativeDocument }>({
    action: 'edit_design', id, basis: basis(selected), edit,
  })
  project.value = result.project
  if (id === documentId.value) showDocument(id, result.document)
  else await readDocument(documentId.value)
  recordEdit(id, selected.contents)
  emit('designChanged')
  status.value = edit.kind === 'set_memory_bytes' ? 'Native memory image saved.' : 'Native graphical edit saved.'
}
function dropCatalog(type: string, sheet: string, position_nm: [number, number]) {
  const selected = current.value, id = documentId.value, design = selected?.design
  if (!selected || design?.kind !== 'schematic' || dirty.value || busy.value) return
  void perform(async () => {
    const catalog = await call<{ variants: NativeComponentVariant[] }>({ action: 'read_catalog', id, basis: basis(selected) })
    const part = catalog.variants.find(variant => variant.catalog_type === type)
    if (!part) throw new Error('The component is unavailable in the linked native libraries.')
    const used = new Set(design.symbols.map(symbol => symbol.reference))
    let index = 1
    while (used.has('U' + index)) index++
    const { library, component, revision, variant } = part
    await writeDesign(id, selected, { kind: 'place_component', placement: {
      library, component, revision, variant, sheet, position_nm,
      instance: 'part-' + crypto.randomUUID(), reference: 'U' + index,
    } })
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
  if (!selected || previous?.view !== documentId.value || editingDisabled.value) return
  void perform(async () => {
    const target = previous.id === documentId.value ? selected : await call<NativeDocument>({ action: 'read', id: previous.id })
    if (target.manifest_revision !== selected.manifest_revision) throw new Error('The project changed. Reopen the document before retrying.')
    let entry: HistoryChange
    if ('resources' in previous) {
      const result = await call<BatchResult>({ action: 'restore_design', id: previous.id,
        basis: basis(target), contents: previous.resources })
      project.value = result.project
      if (previous.id === documentId.value) showDocument(previous.id, result.document)
      else await readDocument(documentId.value)
      emit('designChanged')
      entry = { id: previous.id, resources: result.history }
    } else {
      await writeContents(previous.id, target, previous.contents)
      entry = { id: previous.id, contents: target.contents }
    }
    from.value = from.value.slice(0, -1)
    to.value = [...to.value, { ...entry, view: previous.view }]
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
  if (!selected?.standard_library_available || editingDisabled.value) return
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
async function reverseProjection(event: Event) {
  const input = event.target as HTMLInputElement
  const graph = input.files?.[0], selected = current.value
  input.value = ''
  if (!graph || !selected || !canImport.value || props.locked) return
  const id = documentId.value
  const read = ++projectionRead
  const currentRead = () => read === projectionRead && !controller.signal.aborted && canImport.value && !props.locked
  try {
    if (graph.size > 2_000_000) throw new Error('Projection exceeds the circuit file size limit.')
    const bytes = await graph.text()
    if (!currentRead()) return
    await perform(async () => {
      project.value = await call<Summary>({
        action: 'import_projection', schematic: id, manifest_revision: selected.manifest_revision,
        document_revision: selected.document_revision, graph: bytes,
      })
      emit('designChanged')
      await readDocument(id)
      clearHistory()
      status.value = 'Schematic updated from the projection.'
    })
  } catch (failure) {
    if (!currentRead()) return
    status.value = ''
    error.value = failure instanceof Error ? failure.message : 'Cannot read the projection file.'
  }
}
function packageAction(action: 'export_package' | 'verify_package' | 'restore_package') {
  void perform(async () => {
    const result = await call<{ file?: string; directory?: string }>({ action })
    status.value = result.directory ? 'Restored to ' + result.directory : (action === 'export_package' ? 'Exported ' : 'Verified ') + result.file
  })
}
</script>

<template>
  <div class="native-project-panel">
    <div class="native-design-surface">
      <div v-if="!design" class="native-empty">
        <p v-if="!project">No native project open</p>
        <p v-else-if="currentEntry">Select a design tab to edit the project.</p>
        <p v-else-if="!project.documents.some(row => row.kind === 'assembly' || row.kind === 'schematic')">
          Initialize the standard workspace or register native documents to start editing.
        </p>
        <p v-else>Select a native design document.</p>
        <button v-if="!project" type="button" :disabled="locked" @click="openFile">Open Project Manager</button>
      </div>
      <KeepAlive v-if="project" :key="sessionVersion" :max="2">
        <NativeSchematicEditor v-if="design?.kind === 'schematic'" :key="documentId"
          :design="design" :variants="variants" :requested-part="requestedPart" :disabled="editingDisabled"
          @read-catalog="readCatalog" @edit="editDesign" @drop-catalog="dropCatalog" />
        <NativeAssemblyEditor v-else-if="design?.kind === 'assembly'" ref="assemblyEditor" :key="documentId"
          :design="design" :disabled="editingDisabled"
          :schematics="project?.documents.filter(document => document.kind === 'schematic') ?? []" :library="placementLibrary" :wiring-schematic="assemblySchematic"
          :drawing="linkedDrawing?.design?.kind === 'schematic' ? linkedDrawing.design : undefined"
          :requested-assembly-part="requestedAssemblyPart"
          @edit="editDesign" @edit-schematic="editLinkedDrawing" @read="readAssemblyPlacements" @place="placeInAssembly"
          @wire="addPhysicalLink" @replace-capacitor="replaceCapacitor" />
      </KeepAlive>
      <NativeAssemblyWiring v-if="design?.kind === 'assembly'" :key="'wiring:' + documentId"
        :schematics="project?.documents.filter(item => item.kind === 'schematic') ?? []" :disabled="editingDisabled"
        :graph="wiring" @read="readWiring" @add="addPhysicalLink"
        @remove="link => editDesign({ kind: 'remove_physical_link', link })" />
      <NativeMemoryEditor v-if="design?.kind === 'schematic' && design.memory_instances"
        :key="'memory:' + documentId" :design="design" :disabled="editingDisabled" @edit="editDesign" />
    </div>
    <div v-if="status || error || recoveryError" class="native-project-feedback">
      <p v-if="status" role="status">{{ status }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="recoveryError" role="alert">{{ recoveryError }}</p>
    </div>
    <details ref="panel" class="native-project-manager">
      <summary>Local Project Manager</summary>
      <fieldset :disabled="busy || locked">
        <legend>Local Project Manager</legend>
        <template v-if="!project || projectIntent">
          <label>Project helper token <input ref="tokenInput" v-model="pendingToken" type="password" autocomplete="off" spellcheck="false"></label>
          <button v-if="!project || projectIntent === 'open'" type="button" @click="openProject(false)">Open native project</button>
          <template v-if="!project || projectIntent === 'new'">
            <label>Native project ID <input v-model="projectIdentifier"></label>
            <label>Native project name <input ref="newNameInput" v-model="projectName"></label>
            <button type="button" :disabled="!projectIdentifier.trim() || !projectName.trim()" @click="openProject(true)">Create native project</button>
          </template>
          <button v-if="project" type="button" @click="cancelProjectTransition">
            {{ projectIntent === 'new' ? 'Cancel new project' : 'Cancel open project' }}
          </button>
        </template>
        <template v-else>
          <p>{{ project.name }}</p>
          <button type="button" :disabled="dirty" @click="openProjectForm">Switch native project</button>
          <button type="button" :disabled="dirty" @click="closeProject">Close native project</button>
          <button v-if="project.standard_library_available" type="button" :disabled="editingDisabled" @click="initializeStandard">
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
              @change="selectDocument($event.target as HTMLSelectElement)">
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
            <template v-if="current.design">
              <button type="button" :disabled="!canUndo" @click="applyHistory('undo')">Undo native edit</button>
              <button type="button" :disabled="!canRedo" @click="applyHistory('redo')">Redo native edit</button>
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
            <label>Apply CircuitGraph to the native schematic
              <input ref="importInput" type="file" accept=".json,application/json" :disabled="dirty" @change="reverseProjection">
            </label>
          </template>
          <button v-if="schematic || assemblySchematic" type="button" :disabled="dirty" @click="generate">Generate CircuitGraph 1.3</button>
          <details>
            <summary>Native project package</summary>
            <button type="button" :disabled="dirty" @click="packageAction('export_package')">Export .cirpkg</button>
            <button type="button" @click="packageAction('verify_package')">Verify .cirpkg</button>
            <button type="button" @click="packageAction('restore_package')">Restore to new folder</button>
          </details>
        </template>
      </fieldset>
    </details>
  </div>
</template>

<style scoped>
.native-project-panel {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto auto;
  gap: var(--cedl-gap);
  min-block-size: 0;
}
.native-design-surface {
  container-type: size;
  min-inline-size: 0;
  overflow: auto;
  background: var(--cedl-white);
  border: 1px solid var(--cedl-line);
  border-radius: var(--cedl-radius);
}
.native-empty {
  display: flex;
  min-block-size: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  color: var(--cedl-muted);
}
.native-project-manager {
  padding: 6px 8px;
  background: var(--cedl-panel);
  border: 1px solid var(--cedl-line);
  border-radius: var(--cedl-radius);
}
.native-project-manager summary { cursor: pointer; color: var(--cedl-blue); }
.native-project-manager fieldset { min-inline-size: 0; }
.native-project-manager > fieldset {
  max-block-size: min(24dvh, 200px);
  overflow: auto;
  margin: 4px 0 0;
  border-color: var(--cedl-line);
}
.native-project-feedback p { margin: 0; padding-inline: 4px; }
.native-empty button, .native-project-panel :deep(fieldset button) {
  color: var(--cedl-blue);
  background: var(--cedl-panel);
  border-color: var(--cedl-line);
}
.native-empty button:hover:not(:disabled), .native-project-panel :deep(fieldset button:hover:not(:disabled)) {
  background: var(--cedl-hover);
}
.native-project-panel :deep(label) { color: var(--cedl-muted); }
.native-project-panel :deep(:is(input:not([type=checkbox]), select, textarea)) {
  color: var(--cedl-ink);
  background: var(--cedl-white);
  border-color: var(--cedl-line);
}
.native-project-panel :deep(:is([role=alert])) { color: var(--cedl-danger); }
</style>
