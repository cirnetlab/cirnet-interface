import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComponentPose, WireIdentity, WireVisual } from '../../src/types/circuit'
import { defaultWireVisual, wireKey } from '../../src/wires/presentation/wireVisual'
import { shiftedWireCopy, wireCopyAtContact } from '../../src/wires/editing/wireClipboard'
import { solveFeasibleWireRoute } from '../../src/wires/editing/wireFeasibility'
import { closestSegmentApproach } from '../../src/electrical/mounting/leadPath'
import { renderRouteContext } from '../../src/three/selection/SelectionGhostRoutes'
import { solveWireRoute } from '../../src/wires/routing/wireRouting'
import { createWireLayoutCache } from '../../src/wires/routing/wireLayout'
import { renderWireDiameter, WIRE_MIN_BEND_RADIUS } from '../../src/wires/presentation/wireAppearance'
import { deriveWireParts } from '../../src/three/wires/WireTerminals'
import { nativeContact, nativeJumper, nativePlacement, renderedWire, wireHarness } from '../helpers/wireHarness'

function fixture(rotation = 0, sharpReturn = false) {
  const board = { id: 'board', type: 'BREADBOARD', position: { x: 2, y: .1, z: 3 }, rotation }
  const angle = rotation * Math.PI / 180
  const visual: WireVisual = { version: 1, color: '#8656a8', routeMode: 'FREE', thickness: .052, height: .07,
    layer: 2, frameModuleId: board.id, controlPoints: [
      { space: 'module', moduleId: board.id, position: { x: sharpReturn ? -3.5 : -3.8, y: .6, z: -.4 } },
      { space: 'world', position: sharpReturn ? { x: 2, y: .75, z: 3 }
        : { x: 2 - 3.5 * Math.cos(angle) + .2 * Math.sin(angle), y: .75, z: 3 + 3.5 * Math.sin(angle) + .2 * Math.cos(angle) } },
    ] }
  const wire = { source: 'board.contact:terminal:A:01', destination: 'board.contact:terminal:J:08' }
  return { board, visual, wire }
}

test('a copied sharp return whose rounded insulation overlaps is rejected atomically', async () => {
  const { board, visual } = fixture(0, true)
  const jumper = nativeJumper('source', board.id, 'terminal:A:01', 'terminal:J:08', visual)
  const design = { kind: 'assembly' as const, placements: [nativePlacement(board.id, board.type, board.position)], jumpers: [jumper] }
  const h = await wireHarness({ design, tool: 'select' })
  try {
    h.dispatch('onContextmenu', h.wireEvent(renderedWire(jumper)))
    await h.sync()
    h.click('Duplicate selection')
    const target = h.endpointEvent(nativeContact(board.id, 'terminal:A:02'))
    h.move(target)
    await h.sync()
    assert.match(h.view.text(), /intersect another route/)
    assert.equal(h.manager.scene.getObjectByName('wire-duplicate-preview')?.userData.valid, false)
    h.down(target)
    await h.sync()
    assert.equal(h.design.value, design)
    assert.equal(h.wireRequests.length, 0)
  } finally { h.dispose() }
})

test('shared endpoint convergence stays local and cannot exempt a long insulation overlap', () => {
  const visual = { ...defaultWireVisual(), thickness: .052, routeMode: 'FREE' as const }
  const first = { source: 'S.OUT', destination: 'A.IN' }, second = { source: 'S.OUT', destination: 'B.IN' }
  const peer = { ...first, metadata: { wireVisual: visual } }
  const context = (spread: number) => ({ modulePose: () => null, endpoint: (endpoint: string) => ({
    endpoint, position: endpoint === 'S.OUT' ? { x: 0, y: 1, z: 0 } : { x: 4, y: 1, z: endpoint === 'A.IN' ? 0 : spread },
  }) })
  assert.ok(solveFeasibleWireRoute(second, visual, [peer], context(1)), 'diverging bodies may share their local terminal convergence')
  assert.equal(solveFeasibleWireRoute(second, visual, [peer], context(.2)), null,
    'a common endpoint cannot exempt overlap farther along the bodies')
})

test('route-mode toolbar changes reject an overlapping bundle without a native route command', async () => {
  const { board, wire, visual } = fixture(0, true), copy = shiftedWireCopy([board], wire, visual, 1)
  const first = nativeJumper('first', board.id, 'terminal:A:01', 'terminal:J:08', visual)
  const second = nativeJumper('second', board.id, 'terminal:A:02', 'terminal:J:09', copy.visual)
  const design = { kind: 'assembly' as const, placements: [nativePlacement(board.id, board.type, board.position)], jumpers: [first, second] }
  const h = await wireHarness({ design, tool: 'select' })
  try {
    h.down(h.wireEvent(renderedWire(first)))
    await h.sync()
    h.click('Orthogonal 90° route mode')
    await h.sync()
    assert.equal(h.design.value, design)
    assert.equal(h.edits.length, 0)
    assert.match(h.view.text(), /insufficient bend or insulation clearance/)
  } finally { h.dispose() }
})

test('consecutive rigid copies retain visual anchors and clear the actual rounded insulation envelopes', () => {
  const { board, wire, visual } = fixture()
  const copies = [1, 2].map(step => {
    const source = 'board.contact:terminal:A:0' + (step + 1)
    const copy = wireCopyAtContact([board], wire, visual, source)
    assert.equal(copy.wire.destination, 'board.contact:terminal:J:' + String(8 + step).padStart(2, '0'))
    assert.equal(copy.visual.color, visual.color)
    assert.equal(copy.visual.routeMode, visual.routeMode)
    assert.equal(copy.visual.height, visual.height)
    assert.equal(copy.visual.thickness, visual.thickness)
    assert.equal(copy.visual.layer, visual.layer)
    assert.equal(copy.visual.frameModuleId, visual.frameModuleId)
    assert.ok(Math.abs(copy.visual.controlPoints[0].position.x - (-3.8 + .13 * step)) < 1e-10)
    assert.ok(Math.abs(copy.visual.controlPoints[1].position.x - (-1.5 + .13 * step)) < 1e-10)
    assert.equal(copy.visual.controlPoints[0].position.y, .6)
    assert.equal(copy.visual.controlPoints[1].position.z, 3.2)
    return copy
  })
  const context = renderRouteContext(() => [board])
  const inputs = [{ wire, visual }, ...copies].map(input => ({ ...input, route: solveWireRoute(input.wire, input.visual, context)! }))
  const layouts = createWireLayoutCache().sync(inputs)
  const bodies = inputs.map(input => {
    const diameter = renderWireDiameter(input.visual)
    const path = deriveWireParts(layouts.get(wireKey(input.wire))!, diameter).bodyPath
    assert.ok(path.bendRadii.every(radius => radius >= WIRE_MIN_BEND_RADIUS - 1e-8))
    return { diameter, path }
  })
  for (const [a, first] of bodies.entries()) {
    for (const second of bodies.slice(a + 1)) {
      let minimum = Infinity
      for (let i = 1; i < first.path.samples.length; i++) {
        for (let j = 1; j < second.path.samples.length; j++) {
          minimum = Math.min(minimum, closestSegmentApproach(first.path.samples[i - 1], first.path.samples[i],
            second.path.samples[j - 1], second.path.samples[j]).distance)
        }
      }
      const clearance = (first.diameter + second.diameter) / 2 + first.path.sampleError + second.path.sampleError
      assert.ok(minimum >= clearance - 1e-8, 'copies clear their rounded insulation')
    }
  }
})

test('rotated breadboard copies advance local X and transform world anchors without changing height or point ownership', () => {
  const { board, wire, visual } = fixture(90)
  const { visual: copy } = wireCopyAtContact([board], wire, visual, 'board.contact:terminal:A:02')
  assert.ok(Math.abs(copy.controlPoints[0].position.x + 3.67) < 1e-10)
  assert.equal(copy.controlPoints[0].space, 'module')
  assert.ok(Math.abs(copy.controlPoints[1].position.x - 2.2) < 1e-10)
  assert.ok(Math.abs(copy.controlPoints[1].position.z - 6.37) < 1e-10)
  assert.equal(copy.controlPoints[1].position.y, .75)
})

test('same-orientation boards support a shared rigid copy; unequal local-X directions reject without deforming the route', () => {
  const boards: ComponentPose[] = [
    { id: 'a', type: 'BREADBOARD_630', position: { x: -4, y: 0, z: 0 }, rotation: 90 },
    { id: 'b', type: 'BREADBOARD_630', position: { x: 4, y: 0, z: 0 }, rotation: 90 },
  ]
  const wire: WireIdentity = { source: 'a.contact:terminal:A:01', destination: 'b.contact:terminal:J:01' }
  const visual: WireVisual = { ...defaultWireVisual(), color: '#397ec6', thickness: .04, routeMode: 'ORTHOGONAL',
    controlPoints: [{ space: 'module', moduleId: 'b', position: { x: -4.03, y: .5, z: 0 } }] }
  const target = 'a.contact:terminal:A:02'
  assert.ok(Math.abs(wireCopyAtContact(boards, wire, visual, target).visual.controlPoints[0].position.x + 3.9) < 1e-10)
  assert.throws(() => wireCopyAtContact([{ ...boards[0] }, { ...boards[1], rotation: 180 }],
    wire, visual, target, boards), /No matching destination contact/)
})

test('copying at the edge or using ports rejects without fabricating endpoints', () => {
  const { board, wire, visual } = fixture()
  assert.throws(() => wireCopyAtContact([board], wire, visual, 'board.contact:terminal:A:63'), /No matching destination contact/)
  assert.throws(() => wireCopyAtContact([board, { id: 'LED', type: 'LED' }],
    { ...wire, destination: 'LED.IN' }, visual, 'board.contact:terminal:A:02'), /ports must be selected explicitly/)
})

test('declared power-rail contacts advance by one pitch and reject physical gaps rather than jumping to the next numeric ID', () => {
  const visual = defaultWireVisual()
  for (const [type, source, destination, nextSource, nextDestination] of [
    ['BREADBOARD_830', 'rail:top-positive:01', 'rail:bottom-negative:01', 'rail:top-positive:02', 'rail:bottom-negative:02'],
    ['BREADBOARD_630', 'terminal:A:01', 'terminal:J:01', 'terminal:A:02', 'terminal:J:02'],
    ['BREADBOARD_100', 'rail:positive:01', 'rail:negative:01', 'rail:positive:02', 'rail:negative:02'],
  ]) {
    const boards = [{ id: 'BOARD', type, position: { x: 0, y: 0, z: 0 } }]
    assert.deepEqual(shiftedWireCopy(boards, { source: `BOARD.contact:${source}`, destination: `BOARD.contact:${destination}` }, visual, 1).wire,
      { source: `BOARD.contact:${nextSource}`, destination: `BOARD.contact:${nextDestination}` })
  }
  const rails = [{ id: 'BOARD', type: 'BREADBOARD_100' }]
  assert.throws(() => shiftedWireCopy(rails, { source: 'BOARD.contact:rail:positive:05', destination: 'BOARD.contact:rail:negative:05' }, visual, 1), /No next contact/)
  assert.throws(() => shiftedWireCopy(rails, { source: 'BOARD.contact:rail:positive:99', destination: 'BOARD.contact:rail:negative:01' }, visual, 1), /breadboard contacts/)
})
