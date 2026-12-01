import type { TestContext } from 'node:test'
import type { CircuitGraphV13, Project, SessionView, VirtualCircuitDocument } from '@cirnet/contracts/dto'
import { createPinia, setActivePinia } from 'pinia'
import { configureApiClient } from '../../src/services/api/client'
import { useProjectStore } from '../../src/stores/documents/projects'
import type { NativeProjectionTarget } from '../../src/composables/workbench/useNativeWorkbench'

export const nativeTarget: NativeProjectionTarget = {
  token: 'a'.repeat(64),
  schematic: 'schematic',
  assembly: null,
  manifestRevision: 'b'.repeat(64),
  documentRevision: 'c'.repeat(64),
}

export function projection(target = nativeTarget): CircuitGraphV13 {
  return {
    schema_version: '1.3',
    circuit_id: 'native-reference',
    provenance: {
      kind: 'native',
      project_id: 'local-project',
      manifest_sha256: target.manifestRevision,
      schematic_id: target.schematic,
      resources: [{ id: target.schematic, kind: 'schematic', sha256: target.documentRevision }],
    },
    instances: [],
    nets: [],
  }
}

export function remoteProject(project_id = 'p1', owner_id = 'owner', revision = 1): Project {
  return {
    schema_version: '1.0', project_id, owner_id, name: 'Lab project', description: '',
    revision, created_at: 1, updated_at: revision, access_scope: 'private',
  }
}

export function remoteCircuit(changes: Partial<VirtualCircuitDocument> = {}): VirtualCircuitDocument {
  return {
    schema_version: '3.0', graph_schema_version: '1.3', document_id: 'd1', project_id: 'p1',
    owner_id: 'owner', name: 'Reference circuit', revision: 1, graph: projection(),
    created_at: 1, updated_at: 1, ...changes,
  }
}

export function circuitPage(documents: VirtualCircuitDocument[] = [], next_cursor: string | null = null) {
  return Response.json({
    schema_version: '3.0',
    items: documents.map(({ graph: _projection, ...summary }) => summary),
    next_cursor,
  })
}

export function projectPage(items: Project[] = [], next_cursor: string | null = null) {
  return Response.json({ schema_version: '1.0', items, next_cursor })
}

export function session(id: string): SessionView {
  return {
    schema_version: '1.0',
    authenticated: true,
    principal: { principal_id: id, kind: 'USER', role: 'STUDENT' },
    csrf_token: 'a'.repeat(64), expires_at: 100, guest_enabled: true, claim_available: false,
  }
}

export function mockBrowserFetch(context: TestContext, fetcher: typeof fetch) {
  return context.mock.method(globalThis, 'fetch', fetcher)
}

export function projectStore(context: TestContext, fetcher: typeof fetch, owner = 'owner') {
  setActivePinia(createPinia())
  configureApiClient({ fetcher, controlClientId: () => 'test-control-client' })
  const projects = useProjectStore()
  context.after(() => { projects.dispose(); configureApiClient({}) })
  projects.setPrincipal(owner)
  return projects
}
