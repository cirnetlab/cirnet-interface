import { Box3, Mesh, MeshPhysicalMaterial, Vector3, WebGLRenderer } from 'three'
import { getPartForType, MM_TO_WORLD, physicalDescriptorForPart } from '../../src/data/partCatalog'
import { solveFlexibleMount, resolveFlexibleGeometry } from '../../src/electrical/mounting/flexibleGeometry'
import { solveMounting } from '../../src/electrical/mounting/mounting'
import type { AssemblyPlacementView } from '../../src/three/scene/AssemblyScene'
import { createSceneManager } from '../../src/three/scene/SceneManager'
import type { Point3 } from '../../src/types/circuit'

const canvas = document.querySelector('canvas')!
const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
const manager = createSceneManager({ renderer })
const board = { id: 'BB', type: 'BREADBOARD', position: { x: 0, y: 0, z: 0 } }
const root = manager.scene.getObjectByName('native-assembly')!
const mm = ({ x, y, z }: Point3): [number, number, number] => [x / MM_TO_WORLD, y / MM_TO_WORLD, z / MM_TO_WORLD]
function resize() { manager.resize(innerWidth, innerHeight) }
resize()
addEventListener('resize', resize)

function place(type: string, last?: number, properties?: Record<string, unknown>) {
  const part = getPartForType(type)
  if (!part) throw Error('Unknown gallery package ' + type)
  const view: AssemblyPlacementView = { id: 'PART', type, part, properties, position: [0, 0, 0] }
  if (last) {
    const fit = solveFlexibleMount(type, board.id, 'terminal:C:10', 'terminal:C:' + last, [board])
    if (!fit.valid || !fit.mount) throw Error(fit.reason)
    const geometry = resolveFlexibleGeometry({ id: view.id, type, mount: fit.mount }, part, board)
    view.position = mm(geometry.position)
    const [a, b, c] = geometry.matrix
    view.transform = [a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z]
    view.flexible = { part, geometry }
  } else {
    const fit = solveMounting(type, { x: 0, y: .309, z: 0 }, 0, [board])
    if (!fit?.valid) throw Error(fit?.reason || 'No rigid gallery mount')
    view.position = mm(fit.position)
    view.rigid = { boardType: board.type, contacts: fit.mount.contacts }
  }
  manager.showAssemblyPlacements([{ id: board.id, type: board.type, position: [0, 0, 0] }, view], [])
  return physicalDescriptorForPart(part)
}

function modelBody() {
  const model = root.children.find(child => child.userData.assemblyId === 'PART')
  const body = model?.getObjectByName('package-body')
  if (!model || !(body instanceof Mesh)) throw Error('The gallery package was not rendered')
  return { model, body }
}

function frame(direction: [number, number, number], detail = false) {
  const { model, body } = modelBody()
  const bounds = new Box3().setFromObject(body)
  const center = bounds.getCenter(new Vector3()), size = bounds.getSize(new Vector3())
  if (detail) center.x = bounds.min.x + size.x * .08
  const camera = manager.camera
  camera.up.set(0, 1, 0)
  const axis = new Vector3(...direction).normalize()
  if (Math.abs(axis.y) === 1) camera.up.set(0, 0, -1)
  camera.position.copy(center).addScaledVector(axis, (detail ? Math.min(size.x, size.z) : size.length()) * 1.65)
  camera.lookAt(center)
  camera.updateMatrixWorld()
  renderer.render(manager.scene, camera)

  const pixels: Vector3[] = []
  for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
    for (const z of [bounds.min.z, bounds.max.z]) pixels.push(new Vector3(x, y, z).project(camera))
  }
  const extent = (axis: 'x' | 'y') => Math.max(...pixels.map(point => point[axis])) - Math.min(...pixels.map(point => point[axis]))
  return {
    bodyPixels: Math.max(extent('x') * innerWidth / 2, extent('y') * innerHeight / 2),
    camera: camera.position.toArray(), size: size.toArray(),
    terminals: Object.keys(model.userData.resolvedPinAnchors ?? {}),
    selected: model.children.some(child => child.userData.isOutline),
  }
}

function optics() {
  const { model, body } = modelBody(), material = body.material as MeshPhysicalMaterial
  return {
    color: material.color.getHexString(), opacity: material.opacity, transmission: material.transmission,
    roughness: material.roughness,
    frame: ['package-led-anode-post', 'package-led-cathode-stem', 'package-led-cathode-anvil', 'package-led-die']
      .map(name => Boolean(model.getObjectByName(name)?.visible)),
  }
}

export type SealedPackageGallery = { place: typeof place; frame: typeof frame; optics: typeof optics }
Object.assign(window, { sealedPackageGallery: { place, frame, optics } satisfies SealedPackageGallery })
document.body.dataset.ready = 'true'
