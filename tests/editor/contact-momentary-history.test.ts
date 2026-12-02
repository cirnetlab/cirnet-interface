import test from 'node:test'
import assert from 'node:assert/strict'
import { createContactInteraction } from '../../src/editor/interaction/contactInteraction'
import { getPartForType, physicalDescriptorForPart } from '../../src/data/partCatalog'
import type { ComponentPose } from '../../src/types/circuit'

/** A held physical input uses the transient port independently of authored edits. */
function fixture(initial = false) {
  const part = getPartForType('PUSH_BUTTON_B3F1000')!
  const button: ComponentPose = {
    id: 'SW', type: part.editorType, physicalDescriptor: physicalDescriptorForPart(part),
    properties: { pressed: initial },
  }
  let active = 'assembly'
  const transient = new Map<string, boolean>()
  const authored: Record<string, boolean>[] = []
  const released: Array<[string, string | null]> = []
  const controller = createContactInteraction({
    module: id => id === button.id ? button : undefined,
    documentId: () => active,
    commit: (_id, patch) => authored.push(patch),
    momentary: (_id, pressed) => pressed ? transient.set(active, true) : transient.delete(active),
    releaseMomentary: (id, document) => {
      released.push([id, document])
      if (document) transient.delete(document)
    },
  })
  return { controller, button, authored, released, transient, switchDocument() { active = 'next' } }
}

const button = { id: 'SW', property: 'pressed' } as const

test('momentary pointer press and release stay outside the authored command port', () => {
  const h = fixture()
  assert.equal(h.controller.begin(1, button), true)
  assert.deepEqual([...h.transient], [['assembly', true]])
  assert.equal(h.button.properties?.pressed, false)
  assert.equal(h.controller.end(2), false)
  assert.deepEqual([...h.transient], [['assembly', true]])
  assert.equal(h.controller.end(1), true)
  assert.equal(h.controller.cancel(1), false)
  assert.equal(h.transient.size, 0)
  assert.deepEqual(h.authored, [])
})

test('switching resources clears only the original momentary scope, including a same-ID control', () => {
  const h = fixture()
  h.controller.begin(1, button)
  h.switchDocument()
  h.transient.set('next', true)
  h.controller.cancel(1)
  h.controller.end(1)
  assert.deepEqual(h.released, [['SW', 'assembly']])
  assert.deepEqual([...h.transient], [['next', true]])
  assert.deepEqual(h.authored, [])
})

test('capturing an already authored pressed state never rewrites that state', () => {
  const h = fixture(true)
  h.controller.begin(1, button)
  h.controller.end(1)
  assert.equal(h.transient.size, 0)
  assert.equal(h.button.properties?.pressed, true)
  assert.deepEqual(h.authored, [])
})
