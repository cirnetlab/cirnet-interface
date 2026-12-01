import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { parseDocumentJson } from '../../domain/document/json'
import { nativeProjectRequest } from '../../services/api/nativeProject'
import type { DesignEdit, NativeSchematic } from '../../components/workbench/execution/nativeDesign'
import { prepareContracts } from '../../contracts/structural'
import { parseLab } from '../../contracts/validation'

export interface NativeProjectionTarget {
  token: string
  schematic: string
  assembly: string | null
  manifestRevision: string
  documentRevision: string
  assemblyRevision?: string
  projectId?: string
}

interface SavedCircuit {
  documentId: string
  revision: number
  graph?: CircuitGraphV13
}

const useNativeReferenceStore = defineStore('nativeReference', () => {
  const target = shallowRef<NativeProjectionTarget>()
  const referenceSelection = ref(0)
  const projected = shallowRef<CircuitGraphV13>()
  const savedCircuit = shallowRef<SavedCircuit>()
  const nativeSchematic = shallowRef<NativeSchematic>()
  const nativeDocumentId = shallowRef<string>()
  let editSchematic: ((edit: DesignEdit) => void) | undefined
  let currentOwner: symbol | undefined

  function selectReferenceSource(owner: symbol, source: NativeProjectionTarget | undefined) {
    if (!source && currentOwner !== owner) return
    currentOwner = source ? owner : undefined
    if (target.value === source) return
    target.value = source
    projected.value = undefined
    referenceSelection.value++
  }

  async function projectReference(signal?: AbortSignal): Promise<CircuitGraphV13> {
    const source = target.value
    if (!source) throw new Error('Open a native schematic to project a reference circuit.')
    if (signal?.aborted) throw signal.reason
    await prepareContracts(['CircuitGraphV13'], 'structural')
    if (signal?.aborted) throw signal.reason
    if (target.value !== source) throw new Error('The selected native schematic changed during projection.')
    const reply = await nativeProjectRequest<{ graph: string }>(source.token, {
      action: 'project',
      schematic: source.schematic,
      assembly: source.assembly,
      manifest_revision: source.manifestRevision,
      document_revision: source.documentRevision,
    }, signal ?? new AbortController().signal)
    if (signal?.aborted) throw signal.reason
    if (target.value !== source) throw new Error('The selected native schematic changed during projection.')
    const graph = parseLab('CircuitGraphV13', parseDocumentJson(reply.graph, 'structural'), 'structural')
    const provenance = graph.provenance
    if (provenance.kind !== 'native' || provenance.manifest_sha256 !== source.manifestRevision ||
        provenance.schematic_id !== source.schematic || source.projectId && provenance.project_id !== source.projectId ||
        (provenance.assembly_id ?? null) !== source.assembly ||
        !provenance.resources.some(resource => resource.kind === 'schematic' &&
          resource.id === source.schematic && resource.sha256 === source.documentRevision) ||
        source.assembly && !provenance.resources.some(resource => resource.kind === 'assembly' &&
          resource.id === source.assembly && (!source.assemblyRevision || resource.sha256 === source.assemblyRevision))) {
      throw new Error('The project helper returned an invalid native projection. Reopen the document to reload its resources and revisions.')
    }
    projected.value = graph
    return graph
  }

  function selectSavedCircuit(value: SavedCircuit | undefined) { savedCircuit.value = value }
  function setSchematic(id: string | undefined, schematic: NativeSchematic | undefined, edit?: (edit: DesignEdit) => void) {
    nativeDocumentId.value = id
    nativeSchematic.value = schematic
    editSchematic = edit
  }
  function applySchematicEdit(edit: DesignEdit) { editSchematic?.(edit) }

  return {
    referenceAvailable: computed(() => target.value !== undefined),
    referenceSelection: computed(() => referenceSelection.value),
    projectedReference: computed(() => projected.value),
    savedCircuit: computed(() => savedCircuit.value),
    nativeSchematic: computed(() => nativeSchematic.value),
    nativeDocumentId: computed(() => nativeDocumentId.value),
    selectReferenceSource,
    projectReference,
    selectSavedCircuit,
    setSchematic,
    applySchematicEdit,
  }
})

export function useNativeWorkbench() {
  const store = useNativeReferenceStore()
  return {
    referenceAvailable: computed(() => store.referenceAvailable),
    referenceSelection: computed(() => store.referenceSelection),
    projectedReference: computed(() => store.projectedReference),
    savedCircuit: computed(() => store.savedCircuit),
    nativeSchematic: computed(() => store.nativeSchematic),
    nativeDocumentId: computed(() => store.nativeDocumentId),
    selectReferenceSource: store.selectReferenceSource,
    projectReference: store.projectReference,
    selectSavedCircuit: store.selectSavedCircuit,
    setSchematic: store.setSchematic,
    applySchematicEdit: store.applySchematicEdit,
  }
}
