import test from 'node:test'
import assert from 'node:assert/strict'
import { captureNativeSelection, buildNativeSelectionCopy } from '../../src/components/workbench/execution/nativeAssemblyClipboard'
import type { NativeAssembly } from '../../src/components/workbench/execution/nativeDesign'
import { nativeContact, nativeJumper, nativePlacement } from '../helpers/wireHarness'

function fixture(): NativeAssembly {
  const board = nativePlacement('BB', 'BREADBOARD_630')
  const part = nativePlacement('R', 'GENERIC_RESISTOR', { x: -1, y: 0.4, z: 0.5 })
  return {
    kind: 'assembly', placements: [board, part],
    jumpers: [nativeJumper('J', 'BB', 'terminal:A:01', 'terminal:A:08')],
  }
}

function ids() {
  let value = 0
  return () => 'copy-' + ++value
}

test('native clipboard captures only selected rows and remaps a copied board and jumper frames', () => {
  const design = fixture()
  const original = design.jumpers![0]
  original.points = [{ position_mm: [4, 8, 2], frame: 'BB' }]
  original.frame = 'BB'
  original.color_rgb = [11, 22, 33]
  const source = captureNativeSelection(design, ['BB'], ['J'])!
  original.points[0].position_mm[0] = 100
  original.color_rgb[0] = 255
  const edit = buildNativeSelectionCopy(design, source, [200, 0, 0], ids())
  assert.deepEqual(edit.instances, [{ source: 'BB', instance: 'copy-1' }])
  assert.deepEqual(edit.links[0].link.start, nativeContact('copy-1', 'terminal:A:01'))
  assert.deepEqual(edit.links[0].link.end, nativeContact('copy-1', 'terminal:A:08'))
  assert.deepEqual(edit.links[0].route?.color_rgb, [11, 22, 33])
  assert.equal(edit.links[0].route?.frame, 'copy-1')
  assert.deepEqual(edit.links[0].route?.points, [{ position_mm: [4, 8, 2], frame: 'copy-1' }])
})

test('moving the clipboard one board pitch changes unselected board contacts and retains a copied part offset', () => {
  const design = fixture()
  const source = captureNativeSelection(design, ['R'], ['J'])!
  const edit = buildNativeSelectionCopy(design, source, [2.54, 0, 0], ids())
  assert.deepEqual(edit.delta_mm, [2.54, 0, 0])
  assert.deepEqual(edit.instances, [{ source: 'R', instance: 'copy-1' }])
  assert.deepEqual(edit.links[0].link.start, nativeContact('BB', 'terminal:A:02'))
  assert.deepEqual(edit.links[0].link.end, nativeContact('BB', 'terminal:A:09'))
  assert.deepEqual(design.jumpers![0].start, { board: 'BB', contact: 'terminal_cA_c01' })
})

test('a contact outside the declared board footprint rejects the whole native candidate', () => {
  const design = fixture()
  const source = captureNativeSelection(design, ['R'], ['J'])!
  const before = JSON.stringify(design)
  assert.throws(() => buildNativeSelectionCopy(design, source, [62 * 2.54, 0, 0], ids()), /declared.*contact/i)
  assert.equal(JSON.stringify(design), before)
  assert.deepEqual(source.placements.map(item => item.id), ['R'])
  assert.equal(source.jumpers[0].id, 'J')
})

test('a port-link clipboard keeps its explicit external port and remaps only selected port owners', () => {
  const design = fixture()
  design.physical_links = [{ id: 'P', start: { kind: 'port', instance: 'R', port: '1' },
    end: nativeContact('BB', 'terminal:A:04') }]
  const source = captureNativeSelection(design, ['R'], ['P'])!
  const edit = buildNativeSelectionCopy(design, source, [2.54, 0, 0], ids())
  assert.deepEqual(edit.links, [{ link: {
    id: 'copy-2', start: { kind: 'port', instance: 'copy-1', port: '1' },
    end: nativeContact('BB', 'terminal:A:05'),
  } }])
})
