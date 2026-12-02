import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import { getPartForModule, getPartForType } from '../../src/data/partCatalog'
import { resolveFlexibleGeometry, solveFlexibleMount } from '../../src/electrical/mounting/flexibleGeometry'
import type { ComponentPose } from '../../src/types/circuit'
import legacy from '@cirnet/contracts/fixtures/component-mechanics-legacy.json' with { type: 'json' }

test('the native scene reconciles sealed flexible dimensions with the exact package and routed leads', () => {
  const [board, resistor] = structuredClone(legacy.modules) as ComponentPose[]
  const historical = getPartForModule(resistor)!, current = getPartForType(resistor.type)!
  const [first, second] = resistor.mount!.contacts
  const fit = solveFlexibleMount(resistor.type, board.id, first.contactId, second.contactId, [board, resistor], { activeId: resistor.id })
  assert.ok(fit.valid && fit.geometry, fit.reason)
  const oldGeometry = resolveFlexibleGeometry(resistor, historical, board)
  const manager = createSceneManager({ renderer: { setSize() {}, render() {}, dispose() {} }, requestFrame: () => 1, cancelFrame() {} })
  const root = manager.scene.getObjectByName('native-assembly')!
  const placed = { id: resistor.id, type: resistor.type, position: [0, 0, 0] as const }
  const show = (part: typeof historical, flexible: typeof oldGeometry) =>
    manager.showAssemblyPlacements([{ ...placed, part, flexible: { part, geometry: flexible } }], [resistor.id])
  const bodySize = () => new Box3().setFromObject(root.children[0]!.getObjectByName('flexible-rigid-body')!).getSize(new Vector3()).toArray()
  try {
    show(historical, oldGeometry)
    const original = root.children[0], before = bodySize()
    show(current, fit.geometry)
    const compact = root.children[0], after = bodySize()
    assert.notEqual(compact, original)
    assert.notDeepEqual(after, before)
    show(historical, oldGeometry)
    assert.notEqual(root.children[0], compact)
    assert.deepEqual(bodySize(), before)
    show(current, fit.geometry)
    assert.deepEqual(bodySize(), after)
    assert.deepEqual(fit.mount?.contacts, resistor.mount!.contacts)
  } finally { manager.dispose() }
})
