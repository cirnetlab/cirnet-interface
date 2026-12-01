import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { parseDocumentJson } from '../../domain/document/json'
import { nativeProjectRequest } from '../../services/api/nativeProject'

export interface NativeProjectionTarget {
  token: string
  schematic: string
  assembly: string | null
  manifestRevision: string
  documentRevision: string
}

const useNativeReferenceStore = defineStore('nativeReference', () => {
  const target = shallowRef<NativeProjectionTarget>()
  const projected = shallowRef<CircuitGraphV13>()
  let currentOwner: symbol | undefined

  function selectReferenceSource(owner: symbol, source: NativeProjectionTarget | undefined) {
    if (!source && currentOwner !== owner) return
    currentOwner = source ? owner : undefined
    target.value = source
    projected.value = undefined
  }

  async function projectReference(signal?: AbortSignal): Promise<CircuitGraphV13> {
    const source = target.value
    if (!source) throw new Error('Open a native schematic to project a reference circuit.')
    if (signal?.aborted) throw signal.reason
    const reply = await nativeProjectRequest<{ graph: string }>(source.token, {
      action: 'project',
      schematic: source.schematic,
      assembly: source.assembly,
      manifest_revision: source.manifestRevision,
      document_revision: source.documentRevision,
    }, signal ?? new AbortController().signal)
    if (signal?.aborted) throw signal.reason
    if (target.value !== source) throw new Error('The selected native schematic changed during projection.')
    const graph = parseDocumentJson(reply.graph, 'structural') as CircuitGraphV13
    if (graph.schema_version !== '1.3' || graph.provenance.kind !== 'native') {
      throw new Error('The project helper returned an invalid native projection.')
    }
    projected.value = graph
    return graph
  }

  return {
    referenceAvailable: computed(() => target.value !== undefined),
    projectedReference: computed(() => projected.value),
    selectReferenceSource,
    projectReference,
  }
})

export function useNativeWorkbench() {
  const store = useNativeReferenceStore()
  return {
    referenceAvailable: computed(() => store.referenceAvailable),
    projectedReference: computed(() => store.projectedReference),
    selectReferenceSource: store.selectReferenceSource,
    projectReference: store.projectReference,
  }
}
