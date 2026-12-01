import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseLab,ContractValidationError} from '../../src/contracts/validation'

const graph = {
  schema_version: '1.3', circuit_id: 'reference', instances: [], nets: [],
  provenance: {
    kind: 'native', project_id: 'demo', schematic_id: 'main', manifest_sha256: 'a'.repeat(64),
    resources: [{ id: 'main', kind: 'schematic', sha256: 'b'.repeat(64) }],
  },
}
const definition = { schema_version: '3.0', assignment_id: 'reference', title: 'Reference',
  assessment_policy: 'FUNCTIONAL_ONLY', lab_endpoints: [], reference_design_graph: graph }
const instructor = { document_kind: 'instructor', owner_id: 'owner', published: true, feedback_policy: 'observed_only' }
const draft = { schema_version: '3.0', assignment_id: 'reference', title: 'Reference',
  owner_id: 'owner', published: true, feedback_policy: 'observed_only', revision: 2,
  published_revision: 2, created_at: 1, updated_at: 2, definition }

test('assignment authoring and instructor views preserve a canonical native reference', () => {
  const view = { ...definition, ...instructor }
  assert.deepEqual(parseLab('AssignmentAuthoringCreateV3', { definition }), { definition })
  assert.deepEqual(parseLab('AssignmentAuthoringDocumentV3', draft), draft)
  assert.deepEqual(parseLab('AssignmentViewV3', view), view)
})

test('assignment authoring and instructor views reject retired or invalid references', () => {
  for (const schema_version of ['1.0', '1.1', '1.2']) {
    const invalid = { ...definition, reference_design_graph: { ...graph, schema_version } }
    assert.throws(() => parseLab('AssignmentAuthoringCreateV3', { definition: invalid }))
    assert.throws(() => parseLab('AssignmentViewV3', { ...instructor, ...invalid }))
  }
  const reference_design_graph = { ...graph, nets: [{ id: 'net', terminals: [{ instance: 'missing', port: 'P' }] }] }
  const invalid = { ...definition, reference_design_graph }
  assert.throws(() => parseLab('AssignmentAuthoringCreateV3', { definition: invalid }),
    error => error instanceof ContractValidationError && error.issues.some(issue =>
      issue.code === 'SCHEMA_CIRCUITGRAPHINVARIANT' && issue.path === '/definition/reference_design_graph/nets/terminals'))
  assert.throws(() => parseLab('AssignmentViewV3', { ...instructor, ...invalid }), ContractValidationError)
})

test('student views reject instructor reference data', () => {
  const view = { schema_version: '3.0', assignment_id: 'reference', title: 'Reference',
    document_kind: 'student', lab_endpoints: [], assessment_policy: 'FUNCTIONAL_ONLY',
    published: true, feedback_policy: 'observed_only' }
  assert.deepEqual(parseLab('AssignmentViewV3', view), view)
  assert.throws(() => parseLab('AssignmentViewV3', { ...view, reference_design_graph: graph }))
})

test('assignment saves enforce endpoint uniqueness and publication metadata', () => {
  const endpoint = { endpoint_id: 'a', role: 'INPUT_SOURCE' }
  assert.throws(() => parseLab('AssignmentAuthoringSaveV3', {
    base_revision: 2, definition: { ...definition, lab_endpoints: [endpoint, endpoint] },
  }), error => error instanceof ContractValidationError && error.issues.some(issue =>
    issue.code === 'DUPLICATE_ID' && issue.path === '/definition/lab_endpoints/1/endpoint_id'))
  assert.throws(() => parseLab('AssignmentAuthoringDocumentV3', { ...draft, published_revision: 3 }), /published revision/i)
  assert.throws(() => parseLab('AssignmentAuthoringDocumentV3', { ...draft, title: 'Different' }), /title differs/i)
})
