import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBitAssignments, parseAuthoringDefinition, copyReferenceDesign } from '../../src/application/assignments/authoring'
import type { AssignmentDefinitionV3, CircuitGraphV13 } from '@cirnet/contracts/dto'
const definition: AssignmentDefinitionV3 = { schema_version: '3.0', assignment_id: 'and-lab', title: 'AND exercise', lab_endpoints: [], assessment_policy: 'FUNCTIONAL_ONLY' }
const reference = (): CircuitGraphV13 => ({
  schema_version: '1.3',
  circuit_id: 'reference',
  provenance: { kind: 'native', project_id: 'example', schematic_id: 'drawing',
    manifest_sha256: 'a'.repeat(64), resources: [{ id: 'drawing', kind: 'schematic', sha256: 'b'.repeat(64) }] },
  instances: [],
  nets: [],
  presentation_json: '{"extension":{"value":9007199254740993}}',
})
test('assignment bit fields accept explicit binary values and reject duplicate or ambiguous inputs', () => {
  assert.deepEqual(parseBitAssignments('x=0, Y.IN=1'), { x: 0, 'Y.IN': 1 })
  for (const text of ['x=true', 'x=2', 'x=0,x=1', 'missing', 'x=', 'x=0,']) assert.throws(() => parseBitAssignments(text))
})
test('authoring validates canonical exchange and preserves opaque reference fields without rounding', () => {
  const value = { ...definition, reference_design_graph: reference() }
  assert.deepEqual(parseAuthoringDefinition(JSON.stringify(value)), value)
  assert.throws(() => parseAuthoringDefinition(JSON.stringify({ ...definition, schema_version: 1 })))
  assert.throws(() => parseAuthoringDefinition('{"schema_version":"3.0","assignment_id":"a","title":"A","lab_endpoints":[],"assessment_policy":"FUNCTIONAL_ONLY","expected_behavior":{"expected_signals":[{"signal":"y","time_ns":9007199254740993,"value":1}]}}'))
})
test('snapshotting the selected project preserves native revisions and isolates subsequent edits', () => {
  const graph = reference()
  const snapshot = copyReferenceDesign(definition, graph)
  assert.equal(graph.provenance.kind, 'native')
  graph.provenance.resources[0]!.sha256 = 'd'.repeat(64)
  assert.deepEqual(snapshot.reference_design_graph, reference())
  assert.equal(definition.reference_design_graph, undefined)
  const invalid = reference()
  invalid.nets = [{ id: 'invalid', terminals: [{ instance: 'missing', port: 'q' }] }]
  assert.throws(() => copyReferenceDesign(definition, invalid))
})
test('canonical Assignment rejects all historical graph shapes', () => {
  for (const version of ['1.0', '1.1', '1.2']) {
    const reference_design_graph = { schema_version: version, circuit_id: 'old', modules: [], connections: [] }
    assert.throws(() => parseAuthoringDefinition(JSON.stringify({ ...definition, reference_design_graph })))
  }
})
