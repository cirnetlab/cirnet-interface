import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultLabelProperties, normalizeLabelProperties, validateLabelProperties } from '../../src/data/labelProperties'
import { normalizeComponentProperties, validateComponentProperties } from '../../src/data/componentProperties'
import { parseLab } from '../../src/contracts/validation'
import { projection } from '../application/nativeProjectFixtures'

test('labels retain Vietnamese and literal markup as bounded plain text without electrical domain', () => {
  const properties = normalizeLabelProperties({ text: 'Điện trở < 1 kΩ\nhttps://example.test/ chỉ là chữ', boardId: 'B' })
  assert.equal(properties.fontSizeMm, 3)
  assert.deepEqual(validateLabelProperties(properties), [])
  assert.deepEqual(normalizeComponentProperties('LABEL', { ...properties }), properties)
  assert.equal(defaultLabelProperties.text, 'Hello')
})

test('label bounds count Unicode codepoints and reject extra fields, controls, lines and invalid colors', () => {
  assert.equal(normalizeLabelProperties({ text: '😀'.repeat(256) }).text, '😀'.repeat(256))
  for (const patch of [{ text: '😀'.repeat(257) }, { text: '1\n2\n3\n4\n5' }, { text: 'x\r' }, { text: 'x\0' }, { version: 2 }, { fontSizeMm: 1.99 }, { fontSizeMm: 6.01 }, { fontSizeMm: true }, { textColor: 'red' }, { backgroundColor: '#fff' }, { paddingMm: 2 }, { boardId: '' }, { widthMm: 99 }, { html: '<b>bad</b>' }]) {
    assert.ok(validateLabelProperties({ ...defaultLabelProperties, ...patch }).length)
    assert.ok(validateComponentProperties('LABEL', { ...defaultLabelProperties, ...patch }).length)
    assert.throws(() => normalizeLabelProperties(patch))
  }
  assert.notEqual(normalizeLabelProperties({}), normalizeLabelProperties({}))
})

test('canonical electrical nets reject a display annotation as an electrical terminal', () => {
  const graph = projection()
  assert.deepEqual(parseLab('CircuitGraphV13', graph), graph)
  assert.throws(() => parseLab('CircuitGraphV13', {
    ...graph, nets: [{ id: 'forged-net', terminals: [{ instance: 'annotation', port: 'OUT' }] }],
  }), /unknown logical terminal/i)
})

test.todo('native board annotations accept the three approved board profiles, reject stale frame identities and leave analog, digital and mixed execution unchanged')
