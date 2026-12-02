import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { getPartForModule, getPartForType, historicalPartCatalog, MM_TO_WORLD, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import { getMechanicalProfile, planFlexibleFootprint, resolveFlexibleGeometry, solveFlexibleMount } from '../../src/electrical/mounting/flexibleGeometry'
import type { NativeAssembly, NativeAssemblyPlacement } from '../../src/components/workbench/execution/nativeDesign'
import type { ComponentPose } from '../../src/types/circuit'
import { dispatch, loadSfc, mountSfc, type HostNode } from '../helpers/vueSfc'
import legacy from '@cirnet/contracts/fixtures/component-mechanics-legacy.json' with { type: 'json' }

test('exact historical and current DIP packages fit the same ordered contacts', () => {
  const board: ComponentPose = { id: 'BB', type: 'BREADBOARD', position: { x: 0, y: 0, z: 0 } }
  const type = 'SN74HC08N'
  const historical = historicalPartCatalog.find(part => part.editorType === type && !part.package.shape)!
  const current = getPartForType(type)!
  const mount = (part: typeof current) =>
    solveMounting(type, { x: 0, y: .309, z: 0 }, 0, [board], 'U', physicalDescriptorForPart(part))
  const old = mount(historical), next = mount(current)
  assert.ok(old?.valid, old?.reason)
  assert.ok(next?.valid, next?.reason)
  assert.equal(current.package.shape?.family, 'dip')
  assert.notEqual(current.revision, historical.revision)
  assert.deepEqual(next.mount.contacts, old.mount.contacts)
  assert.equal(old.mount.boardId, board.id)
})

test('reanchor can retain a sealed historic package while a new fit can explicitly choose the current package', () => {
  const scene = structuredClone(legacy.modules) as ComponentPose[]
  const [board, resistor] = scene
  const before = structuredClone(scene), historical = getPartForModule(resistor)!, current = getPartForType(resistor.type)!
  const [first, second] = resistor.mount!.contacts
  const candidate = solveFlexibleMount(resistor.type, board.id, first.contactId, 'terminal:A:16', scene, {
    activeId: resistor.id, descriptor: physicalDescriptorForPart(historical),
  })
  assert.ok(candidate.valid && candidate.mount, candidate.reason)
  assert.doesNotThrow(() => resolveFlexibleGeometry({ ...resistor, mount: candidate.mount! }, historical, board))
  const next = solveFlexibleMount(resistor.type, board.id, first.contactId, second.contactId, scene, {
    activeId: resistor.id, descriptor: physicalDescriptorForPart(current),
  })
  assert.ok(next.valid && next.mount, next.reason)
  assert.notEqual(current.revision, historical.revision)
  assert.notDeepEqual(current.package.bodyMm, historical.package.bodyMm)
  assert.deepEqual(next.mount.contacts, resistor.mount!.contacts)
  assert.deepEqual(scene, before)
})

test('native mounted lead rebuild previews and applies once at exactly the pinned terminals and contacts', async context => {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() })
  context.after(() => { Reflect.deleteProperty(globalThis, 'document') })
  const part = getPartForType('GENERIC_RESISTOR')!
  const profile = getMechanicalProfile(part.editorType, physicalDescriptorForPart(part))!
  const fit = planFlexibleFootprint(part, profile, 'BREADBOARD', 'terminal:A:10', 'terminal:A:14')
  const mm = ({ x, y, z }: ComponentPose['position'] & { x: number; y: number; z: number }): [number, number, number] =>
    [x / MM_TO_WORLD, y / MM_TO_WORLD, z / MM_TO_WORLD]
  const contacts = fit.contacts.map(binding => ({ terminal: binding.pinId, contact: binding.contactId.replaceAll(':', '_c') }))
  const leads = fit.leads.map(lead => ({ terminal: lead.pinId, control_points_mm: lead.controlPoints.map(mm) }))
  const local_pose: NativeAssembly['placements'][number]['local_pose'] =
    { translation_mm: [0, 0, 0], rotation_xyzw: [0, 0, 0, 1], scale: [1, 1, 1] }
  const design: NativeAssembly = { kind: 'assembly', placements: [
    { id: 'BB', name: 'Breadboard', position: [0, 0, 0], movable: true, local_pose,
      board: { id: 'breadboard-830-v1', revision: 'r1', library: 'cirnet-standard' } },
    { id: 'R', name: 'Resistor', position: mm(fit.position), movable: false, physical: true, releasable: true,
      local_pose: { ...local_pose, translation_mm: mm(fit.position) },
      component: { id: part.id, revision: 'r' + part.revision, variant: 'standard', library: 'cirnet-standard' },
      profile: { id: part.id + '.' + profile.id, revision: 'r' + profile.revision },
      mount: { board: 'BB', mode: 'flexible', contacts, leads } },
  ] }
  const original = structuredClone(design), writes: { schematic: string; placement: NativeAssemblyPlacement }[] = []
  const listeners = new WeakMap<HostNode, () => void>()
  const component = await loadSfc('components/workbench/execution/NativeAssemblyEditor.vue')
  const mount = (design: NativeAssembly) => mountSfc(component, createPinia(), {
    design, disabled: false, schematics: [], wiringSchematic: 'drawing',
    onPlace: (schematic: string, placement: NativeAssemblyPlacement) => writes.push({ schematic, placement }),
  }, node => {
    Object.assign(node, { addEventListener(type: string, listener: () => void) {
      if (type === 'change') listeners.set(node, listener)
    } })
  })
  const click = async (view: ReturnType<typeof mount>, label: string) => {
    const button = view.all().find(node => node.tag === 'button' && node.text.trim() === label)
    assert.ok(button, label)
    dispatch(button, 'onClick')
    await nextTick()
  }
  const selectResistor = async (view: ReturnType<typeof mount>) => {
    const select = view.find('select', 'aria-label', 'Assembly placement')
    Object.assign(select, { options: [{ value: 'R', selected: true }] })
    listeners.get(select)!()
    await nextTick()
  }
  const view = mount(design)
  try {
    await selectResistor(view)
    await click(view, 'Preview rebuilt leads')
    assert.deepEqual(writes.slice(), [])
    await click(view, 'Cancel lead rebuild')
    assert.deepEqual(writes.slice(), [])
    await click(view, 'Preview rebuilt leads')
    await click(view, 'Apply rebuilt leads')
    assert.equal(writes.length, 1)
    const [request] = writes
    assert.equal(request.schematic, 'drawing')
    assert.equal(request.placement.kind, 'flexible_mount')
    if (request.placement.kind === 'flexible_mount') {
      assert.equal(request.placement.instance, 'R')
      assert.equal(request.placement.board, 'BB')
      assert.equal(request.placement.profile, design.placements[1].profile!.id)
      assert.equal(request.placement.profile_revision, design.placements[1].profile!.revision)
      assert.deepEqual(request.placement.routes.map(({ terminal, contact }) => ({ terminal, contact })), contacts)
    }
    assert.deepEqual(design, original)
  } finally { view.app.unmount() }

  const stale = structuredClone(original)
  stale.placements[1].profile!.revision = 'r0'
  const staleBytes = JSON.stringify(stale)
  const staleView = mount(stale)
  try {
    await selectResistor(staleView)
    await click(staleView, 'Preview rebuilt leads')
    assert.match(staleView.text(), /The exact stored mechanical profile is unavailable/)
    assert.ok(!staleView.all().some(node => node.tag === 'button' && node.text.trim() === 'Apply rebuilt leads'))
    assert.equal(writes.length, 1)
    assert.equal(JSON.stringify(stale), staleBytes)
  } finally { staleView.app.unmount() }
})
