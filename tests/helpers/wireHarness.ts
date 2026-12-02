import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import { defineComponent, h, nextTick, shallowRef } from 'vue'
import type {
  DesignEdit, NativeAssembly, NativeJumperRoute, NativePhysicalEndpoint, NativeSchematic,
} from '../../src/components/workbench/execution/nativeDesign'
import { nativeJumperRoute } from '../../src/components/workbench/execution/nativeJumperRoutes'
import { MM_TO_WORLD } from '../../src/data/partCatalog'
import { getBreadboardTopology } from '../../src/electrical/connectivity/BreadboardTopology'
import { catalogContactId, nativeContactId } from '../../src/electrical/mounting/nativeAssemblyGeometry'
import type { AssemblyEndpoint } from '../../src/three/scene/AssemblyScene'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { Point3, WireIdentity, WireVisual } from '../../src/types/circuit'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'
import { defaultWireVisual } from '../../src/wires/presentation/wireVisual'
import { loadSfc, mountSfc, type HostNode } from './vueSfc'

type Placement = NativeAssembly['placements'][number]
type Jumper = NonNullable<NativeAssembly['jumpers']>[number]
type WorkspaceTool = ReturnType<typeof useWorkspaceStore>['tool']
type SceneOptions = Parameters<typeof createSceneManager>[0]
type PointerOptions = Partial<PointerEvent>

export function nativePlacement(id: string, type: string, point: Point3 = { x: 0, y: 0, z: 0 }, yaw = 0): Placement {
  const position: Placement['position'] = [point.x / MM_TO_WORLD, point.y / MM_TO_WORLD, point.z / MM_TO_WORLD]
  const rotation = new Quaternion().setFromEuler(new Euler(0, yaw * Math.PI / 180, 0))
  const m = new Matrix4().makeRotationFromQuaternion(rotation).elements
  const topology = getBreadboardTopology(type)
  return {
    id, name: id, position, movable: true,
    local_pose: { translation_mm: position, rotation_xyzw: rotation.toArray(), scale: [1, 1, 1] },
    transform: [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]],
    ...(topology ? { board: { id: topology.id, revision: 'r' + topology.version, library: 'cirnet-standard' } }
      : { component: { id: type, revision: 'r1', library: 'cirnet-standard', variant: 'default' } }),
  }
}

export function nativeContact(board: string, contact: string): Extract<NativePhysicalEndpoint, { kind: 'contact' }> {
  return { kind: 'contact', board, contact: nativeContactId(contact) }
}

export function nativeJumper(id: string, board: string, first: string, last: string, visual = defaultWireVisual()): Jumper {
  const { kind: _startKind, ...start } = nativeContact(board, first)
  const { kind: _endKind, ...end } = nativeContact(board, last)
  return { id, start, end, ...nativeJumperRoute(visual) }
}

function assemblyEndpoint(endpoint: NativePhysicalEndpoint): AssemblyEndpoint {
  return endpoint.kind === 'port' ? endpoint
    : { kind: 'contact', instance: endpoint.board, contact: catalogContactId(endpoint.contact) }
}

export function renderedWire({ start, end }: Jumper): WireIdentity {
  return {
    source: JSON.stringify(assemblyEndpoint({ kind: 'contact', ...start })),
    destination: JSON.stringify(assemblyEndpoint({ kind: 'contact', ...end })),
  }
}

function applyWireEdit(design: NativeAssembly, edit: DesignEdit): NativeAssembly {
  const jumpers = design.jumpers ?? []
  switch (edit.kind) {
    case 'edit_jumper_route':
      return { ...design, jumpers: jumpers.map(jumper => jumper.id === edit.jumper ? { ...jumper, ...edit.route } : jumper) }
    case 'reorder_jumpers': {
      const order = new Map(edit.jumpers.map((id, index) => [id, index]))
      return { ...design, jumpers: jumpers.map(jumper => ({ ...jumper, layer: order.get(jumper.id) ?? jumper.layer })) }
    }
    case 'remove_physical_link':
      return { ...design, jumpers: jumpers.filter(jumper => jumper.id !== edit.link),
        physical_links: design.physical_links?.filter(link => link.id !== edit.link) }
    default: return design
  }
}

let assemblyComponent: ReturnType<typeof loadSfc> | undefined
function loadAssembly() {
  return assemblyComponent ??= loadSfc('components/workbench/execution/NativeAssemblyEditor.vue', [{
    name: 'assembly-viewport-boundaries',
    setup(build) {
      build.onResolve({ filter: /^three$/ }, args => args.importer.endsWith('NativeAssemblyEditor.vue')
        ? { path: 'renderer', namespace: 'assembly-test' } : undefined)
      build.onResolve({ filter: /\/three\/scene\/SceneManager$|\/workbench\/frameTasks$/ },
        args => ({ path: args.path, namespace: 'assembly-test' }))
      build.onLoad({ filter: /.*/, namespace: 'assembly-test' }, args => {
        if (args.path === 'renderer') return { resolveDir: process.cwd(), contents:
          'export { Euler, Matrix4, Quaternion, Vector3 } from "three"; export class WebGLRenderer {setPixelRatio(){}setSize(){}render(){}dispose(){}}' }
        if (args.path.endsWith('/SceneManager')) return { contents:
          'export const createSceneManager = options => globalThis.__assemblyHarnessScene(options)' }
        return { contents: 'export function observeElementSize(el,resize){resize(1000,700);return {disconnect(){}}}' }
      })
    },
  }])
}

interface HarnessOptions {
  design?: NativeAssembly
  drawing?: NativeSchematic
  tool?: WorkspaceTool
  wiringSchematic?: string
  requestedAssemblyPart?: { type: 'OSCILLOSCOPE' | 'GENERATOR' | 'LABEL' }
  applyEdit?: (design: NativeAssembly, edit: DesignEdit) => NativeAssembly
}

export async function wireHarness(options: HarnessOptions = {}) {
  const Assembly = await loadAssembly()
  const saved = new Map(['window', 'document', '__assemblyHarnessScene'].map(key =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const global = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value })
  const restoreGlobals = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  const captured = new Set<number>()
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  let manager!: ReturnType<typeof createSceneManager>
  const document = Object.assign(new EventTarget(), { hidden: false, createElement: () => ({ getContext: () => null }) })
  global('window', { devicePixelRatio: 1 })
  global('document', document)
  global('__assemblyHarnessScene', ({ canvas: _canvas, ...sceneOptions }: SceneOptions) => {
    manager = createSceneManager({ ...sceneOptions,
      requestFrame(callback) { frames.set(++frameId, callback); return frameId },
      cancelFrame(id) { frames.delete(id) },
    })
    return manager
  })

  const pinia = createPinia()
  setActivePinia(pinia)
  const workspace = useWorkspaceStore(pinia)
  workspace.setTool(options.tool ?? 'wire')
  const design = shallowRef<NativeAssembly>(options.design ?? { kind: 'assembly', placements: [], jumpers: [] })
  const drawing = shallowRef(options.drawing)
  const disabled = shallowRef(false)
  const requestedAssemblyPart = shallowRef(options.requestedAssemblyPart)
  const edits: DesignEdit[] = []
  const schematicEdits: DesignEdit[] = []
  const wireRequests: { schematic: string; start: NativePhysicalEndpoint; end: NativePhysicalEndpoint; route?: NativeJumperRoute; replace?: string }[] = []
  const component = defineComponent({ setup: () => () => h(Assembly, {
    design: design.value, disabled: disabled.value, schematics: [], drawing: drawing.value,
    requestedAssemblyPart: requestedAssemblyPart.value, wiringSchematic: options.wiringSchematic ?? 'schematic',
    onEdit(edit: DesignEdit) {
      edits.push(edit)
      design.value = (options.applyEdit ?? applyWireEdit)(design.value, edit)
    },
    onEditSchematic(edit: DesignEdit) { schematicEdits.push(edit) },
    onWire(schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint, route?: NativeJumperRoute, replace?: string) {
      wireRequests.push({ schematic, start, end, route, replace })
      if (start.kind === 'contact' && end.kind === 'contact' && route) {
        const id = replace ?? 'request-' + wireRequests.length
        const jumper = { id, start: { board: start.board, contact: start.contact }, end: { board: end.board, contact: end.contact }, ...route }
        const jumpers = design.value.jumpers ?? []
        design.value = { ...design.value, jumpers: replace
          ? jumpers.map(item => item.id === replace ? jumper : item) : [...jumpers, jumper] }
      } else {
        design.value = { ...design.value, physical_links: [...(design.value.physical_links ?? []),
          { id: 'request-' + wireRequests.length, start, end }] }
      }
    },
  }) })
  const view = mountSfc(component, pinia, null, node => {
    if (node.tag !== 'canvas') return
    Object.assign(node, {
      focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 }),
      setPointerCapture: (id: number) => captured.add(id), hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    })
  })
  const canvas = view.find('canvas', 'aria-label', 'Assembly placement origins')
  const flush = () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(0))
  }
  const dispose = () => {
    try { view.app.unmount() } finally { restoreGlobals() }
  }
  try {
    assert.ok(manager, view.text())
    manager.camera.position.set(0, 12, 0)
    manager.camera.lookAt(0, 0, 0)
    await nextTick()
    flush()
  } catch (error) {
    dispose()
    throw error
  }

  const pointer = (x: number, y: number, overrides: PointerOptions = {}) => ({
    clientX: x, clientY: y, pointerId: 1, button: 0, altKey: false, preventDefault() {},
    stopPropagation() {}, stopImmediatePropagation() {}, ...overrides,
  } as PointerEvent)
  const eventAt = (point: Point3, overrides: PointerOptions = {}) => {
    const p = manager.project(new Vector3(point.x, point.y, point.z))
    return pointer(p.x, p.y, overrides)
  }
  const dispatch = (event: string, payload: object, node: HostNode = canvas) => {
    const handlers = node.props[event]
    assert.ok(handlers, 'missing rendered ' + event + ' handler on ' + node.tag)
    const types: Record<string, string> = { onPointerdownCapture: 'pointerdown', onPointermove: 'pointermove',
      onPointerup: 'pointerup', onPointercancel: 'pointercancel', onLostpointercapture: 'lostpointercapture' }
    for (const handler of Array.isArray(handlers) ? handlers : [handlers]) {
      ;(handler as (payload: object) => void)(Object.assign({ type: types[event], target: node, currentTarget: node,
        preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} }, payload))
    }
  }
  return {
    design, drawing, disabled, requestedAssemblyPart, workspace, manager, view, canvas, captured, document,
    edits, schematicEdits, wireRequests, pointer, eventAt, dispatch, flush, dispose,
    endpointEvent(endpoint: NativePhysicalEndpoint, overrides: PointerOptions = {}) {
      const visual = assemblyEndpoint(endpoint), key = JSON.stringify(visual)
      manager.registerAssemblyEndpoint(key, visual)
      const point = manager.endpointPosition(key)
      assert.ok(point, 'missing rendered position for ' + key)
      return eventAt(point, overrides)
    },
    wireEvent(wire: WireIdentity, overrides: PointerOptions = {}) {
      const route = manager.wireRoute(wire)
      assert.ok(route, 'missing rendered route')
      const points = route.renderPoints ?? route.points
      for (let index = 1; index < points.length; index++) {
        const a = points[index - 1]!, b = points[index]!
        const event = eventAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }, overrides)
        const hit = manager.pick(event.clientX, event.clientY)
        if (hit?.kind === 'wire' && hit.source === wire.source && hit.destination === wire.destination) return event
      }
      assert.fail('rendered wire has no visible pickable span')
    },
    click(label: string) { dispatch('onClick', {}, view.find('button', 'aria-label', label)) },
    key(key: string, modifiers: Partial<KeyboardEvent> = {}) { dispatch('onKeydown', { key, ...modifiers }) },
    down(event: PointerEvent) { dispatch('onPointerdownCapture', event) },
    move(event: PointerEvent) { dispatch('onPointermove', event) },
    up(event: PointerEvent) { dispatch('onPointerup', event) },
    async sync() { await nextTick(); flush() },
  }
}
