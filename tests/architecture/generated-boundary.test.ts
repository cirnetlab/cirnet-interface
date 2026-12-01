import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLab } from '../../src/types/labValidation'
import { parseDocumentJson } from '../../src/domain/document/json'
import { parseMemoryImage } from '../../src/services/files/memoryImage'
import type { CaptureMetadata } from '../../src/types/lab'
import { ApiError, createApiClient } from '../../src/services/api/client'
import type { ContractMap } from '@cirnet/contracts/dto'
import type { ValidationProfile } from '../../src/contracts/validation'
import conformance from '@cirnet/contracts/fixtures/conformance.json' with { type: 'json' }
import diagnostics from '@cirnet/contracts/fixtures/diagnostics.json' with { type: 'json' }

const graph = {
  schema_version: '1.3', circuit_id: 'canonical', instances: [], nets: [],
  provenance: {
    kind: 'native', project_id: 'p', schematic_id: 'main', manifest_sha256: 'a'.repeat(64),
    resources: [{ id: 'main', kind: 'schematic', sha256: 'b'.repeat(64) }],
  },
}

test('shared canonical diagnostics preserve code, JSON Pointer and profile',()=>{
  for(const item of diagnostics.cases) {
    const name=item.contract as keyof ContractMap,profile=item.profile as ValidationProfile
    assert.throws(()=>parseLab(name,item.value,profile),(error:unknown)=>{
      const issues=(error as {issues?:{code:string;path:string;profile:string}[]}).issues
      return !!issues?.some(issue=>issue.code===item.issue?.code&&issue.path===item.issue.path&&issue.profile===profile)
    },item.id)
  }
})

test('canonical exchange rejects numerical and retired schema versions', () => {
  for (const schema_version of [1.3, '1.0', '1.1', '1.2']) {
    assert.throws(() => parseLab('CircuitGraphV13', { ...graph, schema_version }, 'editor'))
  }
})

test('editor parsing rejects integer literals that would round', () => {
  for (const literal of ['9007199254740993', '-9007199254740993', '9007199254740993e0', '9007199254740993.0']) {
    assert.throws(() => parseDocumentJson('{"value":' + literal + '}'), /precision|represent|integer/i)
  }
  assert.deepEqual(parseDocumentJson('{"value":9007199254740991}'), { value: 9007199254740991 })
})

test('editor parsing preserves exact decimal coordinates and rejects overflow', () => {
  assert.deepEqual(parseDocumentJson('{"position_mm":[0.125,0,0]}'), { position_mm: [0.125, 0, 0] })
  assert.throws(() => parseDocumentJson('{"position_mm":[1e309,0,0]}'))
})

test('generated exchange validation preserves opaque extensions and rejects unresolved references', () => {
  const input = { ...graph, extensions_json: '{"future":{"revision":2}}' }
  assert.deepEqual(parseLab('CircuitGraphV13', input, 'editor'), input)
  assert.throws(() => parseLab('CircuitGraphV13', {
    ...input, nets: [{ id: 'signal', terminals: [{ instance: 'missing', port: 'OUT' }] }],
  }, 'editor'))
})

test('canonical wire visual validation preserves legacy point extension fields', () => {
  const visual = { version: 1, color: '#71b3ce', routeMode: 'FREE', thickness: 0.036,
    controlPoints: [{ space: 'world', position: { x: 1, y: 0.3, z: 2, annotation: { retained: true } }, future: 'keep' }] }
  assert.deepEqual(parseLab('WireVisual', visual, 'editor'), visual)
})

test('contract failures provide structured paths and remain independent of HTTP error classes', () => {
  assert.throws(() => parseLab('LabEndpoint', { endpoint_id: 's', role: 'SCOPE', channel: 0 }), (error: unknown) => {
    assert.ok(error instanceof Error)
    const failure = error as Error & { code?: string; issues?: { path: string; profile: string; code: string; severity: string }[] }
    assert.equal(failure.name, 'ContractValidationError')
    assert.equal(failure.code, 'INVALID_RESPONSE')
    assert.ok(failure.issues?.some(issue => issue.path === '/channel' && issue.profile && issue.code && issue.severity === 'error'))
    return true
  })
})

test('generated memory shape and data-length semantics reject malformed images without coercion', () => {
  assert.deepEqual(parseMemoryImage('{"version":"1.0","word_bits":8,"depth":2,"data":[0,255]}'), { version: '1.0', word_bits: 8, depth: 2, data: [0, 255] })
  for (const value of [
    '{"version":"1.0","word_bits":8,"depth":2,"data":[0]}',
    '{"version":"1.0","word_bits":8,"depth":1,"data":[true]}',
    '{"version":"1.0","word_bits":8,"depth":1,"data":["0"]}',
  ]) assert.throws(() => parseMemoryImage(value))
})

test('HTTP adapter preserves structured contract failures as invalid responses', async () => {
  const client = createApiClient({ fetcher: async () => new Response('{"endpoint_id":"s","role":"SCOPE","channel":0}', { headers: { 'Content-Type': 'application/json' } }) })
  await assert.rejects(client.request('/endpoint', { parse: value => parseLab('LabEndpoint', value) }), (error: unknown) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.code, 'INVALID_RESPONSE')
    assert.ok(error.detail && typeof error.detail === 'object' && 'issues' in error.detail)
    return true
  })
})

test('browser contract registry reports unsupported private contracts explicitly', () => {
  assert.throws(() => Reflect.apply(parseLab, undefined, ['InstrumentationExecutionPlan', {}]), (error: unknown) =>
    error instanceof Error && error.name === 'ContractValidationError' && 'issues' in error &&
    Array.isArray(error.issues) && error.issues.some(issue => issue.code === 'UNKNOWN_CONTRACT'))
})

for (const entry of conformance.cases) {
  if('visibility' in entry&&entry.visibility==='internal') continue
  test(`shared conformance: ${entry.id}`, () => {
    const name = entry.contract as keyof ContractMap, profile = entry.profile as ValidationProfile
    const before = structuredClone(entry.value)
    if (entry.valid) {
      assert.deepEqual(parseLab(name, entry.value, profile), before)
      assert.deepEqual(entry.value, before, 'validation must not normalize its input')
    } else {
      assert.throws(() => parseLab(name, entry.value, profile), (error: unknown) => {
        assert.ok(error instanceof Error && error.name === 'ContractValidationError')
        if ('issue' in entry && entry.issue) {
          const failure = error as Error & { issues: { code: string; path: string; profile: string }[] }
          assert.ok(failure.issues.some(issue => issue.code === entry.issue.code && issue.path === entry.issue.path && issue.profile === profile), JSON.stringify(failure.issues))
        }
        return true
      })
    }
  })
}

// Compile-time regressions: names determine DTOs; callers cannot choose a wire shape.
function parserTypes(value: unknown) {
  const endpoint = parseLab('LabEndpoint', value)
  const identity: string = endpoint.endpoint_id
  // @ts-expect-error Unknown public contract names cannot bypass validation.
  parseLab('NotAContract', value)
  // @ts-expect-error Private execution plans are not browser contracts.
  parseLab('InstrumentationExecutionPlan', value)
  // @ts-expect-error Internal station routing maps are not browser contracts.
  parseLab('StationCapabilities', value)
  // @ts-expect-error A caller cannot select a DTO unrelated to the contract name.
  parseLab<CaptureMetadata>('GeneratorConfiguration', value)
  // @ts-expect-error A typed HTTP result requires a runtime parser.
  createApiClient().request<CaptureMetadata>('/capture')
  return identity
}
void parserTypes
