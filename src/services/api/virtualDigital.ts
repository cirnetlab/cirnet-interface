import type { Experiment, ExperimentInput } from '../../types/experiment'
import type { PhysicalPreviewResult } from '@cirnet/contracts/dto'
import { parseExperiment } from './experiments'
import { apiClient } from './client'
import { callAvailableOperation, hasOperation } from './operations'

export const virtualDigitalAvailable = [
  'validateVirtualCircuit', 'listVirtualCircuits', 'createVirtualCircuit', 'createVirtualExperiment',
].every(hasOperation)
export const virtualAssemblyPreviewAvailable = hasOperation('previewVirtualCircuit')
export const virtualCircuitUpdateAvailable = hasOperation('saveVirtualCircuit')

interface CircuitSelection {
  documentId: string
  name: string
  revision: number
}

// The generated operation checks the response before projecting these fields.
type CircuitSummary = { document_id: string; name: string; revision: number }
function selection(summary: CircuitSummary): CircuitSelection {
  return { documentId: summary.document_id, name: summary.name, revision: summary.revision }
}

export const virtualDigitalApi = {
  async preview(graph: unknown, signal: AbortSignal): Promise<PhysicalPreviewResult> {
    return await callAvailableOperation(apiClient, 'previewVirtualCircuit', { body: graph, signal }) as PhysicalPreviewResult
  },
  async validate(graph: unknown, signal: AbortSignal): Promise<void> {
    const result = await callAvailableOperation(apiClient, 'validateVirtualCircuit', { body: graph, signal })
    const validation = result as { valid: boolean; message?: string }
    if (!validation.valid) throw new Error(validation.message || 'The projection did not pass validation.')
  },
  async list(projectId: string, cursor: string | null, signal: AbortSignal) {
    const result = await callAvailableOperation(apiClient, 'listVirtualCircuits', {
      path: { project_id: projectId }, query: cursor ? { cursor } : {}, signal,
    }) as { items: CircuitSummary[]; next_cursor: string | null }
    return { items: result.items.map(selection), next: result.next_cursor }
  },
  async createCircuit(projectId: string, name: string, graph: unknown, signal: AbortSignal): Promise<CircuitSelection> {
    const result = await callAvailableOperation(apiClient, 'createVirtualCircuit', {
      path: { project_id: projectId }, body: { name, graph }, signal,
    })
    return selection(result as CircuitSummary)
  },
  async updateCircuit(current: CircuitSelection, name: string, graph: unknown, signal: AbortSignal): Promise<CircuitSelection> {
    const result = await callAvailableOperation(apiClient, 'saveVirtualCircuit', {
      path: { document_id: current.documentId }, body: { name, graph, base_revision: current.revision }, signal,
    })
    return selection(result as CircuitSummary)
  },
  async createExperiment(body: ExperimentInput, signal: AbortSignal, key: string): Promise<Experiment> {
    return parseExperiment(await callAvailableOperation(apiClient, 'createVirtualExperiment', {
      body, signal, headers: { 'Idempotency-Key': key },
    }))
  },
}
