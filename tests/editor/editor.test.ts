import { test } from 'node:test'
import assert from 'node:assert/strict'
import { componentCatalog, getDefinition, validateProperties } from '../../src/data/editorCatalog'
import { normalizeComponentProperties } from '../../src/data/componentProperties'
import { createMemoryImage, parseMemoryImage } from '../../src/services/files/memoryImage'
import { parseDocumentJson } from '../../src/domain/document/json'

test('visual supply values validate independently and round-trip without electric ports', () => {
  const defaults = { voltage_v: 0, current_limit_a: 0, power_on: false }
  const values = normalizeComponentProperties('POWER_SUPPLY', { ...defaults, voltage_v: 12, current_limit_a: 2, power_on: true })
  assert.deepEqual(defaults, { voltage_v: 0, current_limit_a: 0, power_on: false })
  for (const patch of [{ voltage_v: 15.1 }, { voltage_v: -0.1 }, { current_limit_a: 5.1 }, { current_limit_a: -0.1 }, { power_on: 1 }]) {
    assert.throws(() => validateProperties('POWER_SUPPLY', { ...values, ...patch }))
  }
  assert.deepEqual(parseDocumentJson(JSON.stringify(values)), { voltage_v: 12, current_limit_a: 2, power_on: true })
  assert.deepEqual(getDefinition('POWER_SUPPLY')!.ports, [])
})

test('required families have explicit functional contracts and visual structures have no ports', () => {
  for (const type of ['BREADBOARD', 'BREADBOARD_630', 'BREADBOARD_100', 'BOARD', 'POWER_SUPPLY', 'RESISTOR', 'CAPACITOR', 'PUSH_BUTTON', 'DIGITAL_SWITCH', 'DIP_SWITCH', 'CLOCK', 'LED', 'SEGMENT_1', 'PROBE', 'DISPLAY', '74HC08', 'ADDER', 'MULTIPLIER', 'MEMORY']) {
    assert.ok(getDefinition(type), type)
  }
  for (const type of ['BREADBOARD', 'BREADBOARD_630', 'BREADBOARD_100', 'BOARD', 'POWER_SUPPLY']) {
    assert.deepEqual(getDefinition(type)?.ports, [])
  }
  assert.equal(getDefinition('74HC08')?.ports.length, 12)
  assert.equal(getDefinition('ADDER')?.partNumber, undefined)
  assert.equal(getDefinition('MULTIPLIER')?.partNumber, undefined)
  assert.equal(new Set(componentCatalog.map(item => item.type)).size, componentCatalog.length)
})

test('memory image files isolate instances, retain exact bytes and reject malformed images', () => {
  const first = createMemoryImage(16), second = createMemoryImage(16)
  first.data[0] = 0xAF
  assert.equal(second.data[0], 0)
  assert.deepEqual(parseMemoryImage(JSON.stringify(first)), first)
  assert.throws(() => parseMemoryImage(JSON.stringify({ ...first, data: [256, ...first.data.slice(1)] })))
  assert.equal(first.data[0], 0xAF)
  assert.equal(second.data[0], 0)
})

test('native raw JSON rejects precision loss before submitting authored bytes', () => {
  assert.throws(() => parseDocumentJson('{"position_nm":[9007199254740993,0]}'), /represented without losing precision/)
  assert.deepEqual(parseDocumentJson('{"positions":[2,-3],"extension":{"untouched":123}}'),
    { positions: [2, -3], extension: { untouched: 123 } })
})
