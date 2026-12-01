import { test } from 'node:test'
import assert from 'node:assert/strict'
import catalog from '@cirnet/contracts/data/signalPortCatalog.json' with { type: 'json' }
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import { ContractValidationError, parseLab } from '../../src/contracts/validation'

const component = (type: string) => {
  const entry = catalog.components.find(item => item.type === type)
  assert.ok(entry, type)
  return entry
}

test('Contracts declares clock, bounded DC, analog and model availability separately', () => {
  assert.deepEqual(component('CLOCK').ports, [{ id: 'OUT', direction: 'output', domain: 'CLOCK' }])
  assert.equal(component('CLOCK').execution, 'DIGITAL')
  assert.deepEqual(component('DIGITAL_SWITCH').ports, [{ id: 'OUT', direction: 'output', domain: 'DIGITAL' }])
  assert.equal(component('DC_SUPPLY').execution, 'DC_DIGITAL')
  assert.deepEqual(component('DC_SUPPLY').ports.map(port => port.domain), ['POWER', 'GROUND'])
  assert.equal(component('RESISTOR_AXIAL').execution, 'DC_DIGITAL')
  assert.ok(component('RESISTOR_AXIAL').ports.every(port => port.domain === 'ANALOG'))
  assert.equal(component('CAPACITOR_CERAMIC').execution, 'UNAVAILABLE')
  assert.ok(component('CAPACITOR_CERAMIC').ports.every(port => port.domain === 'ANALOG'))
  const poweredDigital = component('SN7400N')
  assert.equal(poweredDigital.execution, 'UNAVAILABLE')
  assert.deepEqual([...new Set(poweredDigital.ports.map(port => port.domain))].sort(), ['DIGITAL', 'GROUND', 'POWER'])
  assert.ok(!catalog.components.some(item => item.type === 'NO_MODEL'))
})

const graph = (): CircuitGraphV13 => {
  const library = { id: 'library', version: 'r1', sha256: 'c'.repeat(64) }
  return {
    schema_version: '1.3', circuit_id: 'clocked-design',
    provenance: {
      kind: 'native', project_id: 'bench', schematic_id: 'schematic', manifest_sha256: 'a'.repeat(64),
      resources: [
        { id: 'schematic', kind: 'schematic', sha256: 'b'.repeat(64) },
        { id: library.id, kind: 'library', sha256: library.sha256 },
      ],
    },
    instances: [
      { id: 'CLK', component: { library, component_id: 'clock', revision: 'r1', variant: 'logic' },
        ports: [{ id: 'OUT', direction: 'output', domain: 'clock', width: 1 }] },
      { id: 'U', component: { library, component_id: 'gate', revision: 'r1', variant: 'logic' },
        ports: [{ id: 'CLK', direction: 'input', domain: 'digital', width: 1 }] },
    ],
    nets: [{ id: 'tick', domain: 'clock', terminals: [{ instance: 'CLK', port: 'OUT' }, { instance: 'U', port: 'CLK' }] }],
  }
}

test('CircuitGraph 1.3 preserves authored domain declarations and opaque future metadata', () => {
  const value = graph()
  value.extensions_json = '{"signal_domains":{"version":"2.0","custom":true}}'
  const snapshot = structuredClone(value)
  assert.deepEqual(parseLab('CircuitGraphV13', value, 'structural'), snapshot)
  assert.deepEqual(value, snapshot)
})

test('CircuitGraph 1.3 rejects a malformed domain and a namespace that attempts to override the port declaration', () => {
  const original = graph(), invalidDomain = structuredClone(original)
  const invalid = { ...invalidDomain, instances: [{ ...invalidDomain.instances[0], ports: [{ id: 'OUT', domain: 'UNKNOWN' }] }] }
  const override = { ...original, instances: [{ ...original.instances[0], signal_domains: { version: '1.0', ports: { OUT: 'analog' } } }] }
  for (const [input, path] of [
    [invalid, '/instances/0/ports/0/domain'],
    [override, '/instances/0/signal_domains'],
  ] as const) {
    assert.throws(() => parseLab('CircuitGraphV13', input, 'structural'), error =>
      error instanceof ContractValidationError && error.issues.some(issue => issue.path === path))
  }
})

// The native helper's incompatible_declared_net_domains_leave_the_schematic_unchanged
// covers transactional edit rejection. Hardware owns compatibility and dispatch.
test.todo('Native assembly execution verifies clock-to-digital connectivity and rejects mixed or undeclared connected domains')
