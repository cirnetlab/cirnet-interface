import { Group, Matrix4, Mesh, MeshBasicMaterial, SphereGeometry, Vector3, type Object3D, type Raycaster } from 'three'
import { MM_TO_WORLD, type PartDefinition } from '../../data/partCatalog'
import { getDefinition } from '../../data/editorCatalog'
import { getBreadboardContact, getBreadboardTopology } from '../../electrical/connectivity/BreadboardTopology'
import type { FlexibleGeometry } from '../../electrical/mounting/flexibleGeometry'
import { buildComponentVisual, portAnchor } from '../ComponentModel'
import { applyPowerSupplyControls, supplyControlPatch, type SupplyControl } from '../instruments/PowerSupplyModel'
import type { SceneComponent } from './SceneContent'
import { drawFlexibleFootprint } from '../package/FlexiblePackageGeometry'
import { canUpdatePackageAppearance, updatePackageAppearance } from '../package/PackageAppearance'
import { updateRigidPackageInsertion } from '../package/MountedPackageInsertion'
import { createSelectionOutline } from '../selection/SelectionOutline'
import { disposeObject } from './ObjectResources'
import type { ContactControlHit } from '../../editor/interaction/contactInteraction'

/** Read-only placement presentation. Positions and transforms are already resolved in native world coordinates. */
export interface AssemblyPlacementView {
  id: string
  position: readonly [number, number, number]
  type?: string
  parent?: string | null
  properties?: Record<string, unknown>
  part?: PartDefinition
  flexible?: { part: PartDefinition; geometry: FlexibleGeometry }
  rigid?: { boardType: string; contacts: { pinId: string; contactId: string }[] }
  transform?: readonly [number, number, number, number, number, number, number, number, number]
}

export type AssemblyEndpoint =
  | { kind: 'contact'; instance: string; contact: string }
  | { kind: 'port'; instance: string; port: string }

const paintProperties = new Set(['resistanceOhms', 'tolerancePercent', 'powerWatts', 'capacitanceFarads', 'voltageRatingVolts', 'color'])

export function createAssemblyScene() {
  const root = new Group()
  root.name = 'native-assembly'
  const placementsById = new Map<string, {
    placement: AssemblyPlacementView; model: Object3D; signature: string; selected: boolean
    outline?: Object3D
  }>()

  function show(placements: readonly AssemblyPlacementView[], selected: readonly string[]) {
    const ids = new Set(placements.map(placement => placement.id))
    for (const [id, entry] of placementsById) {
      if (ids.has(id)) continue
      entry.model.removeFromParent()
      disposeObject(entry.model)
      placementsById.delete(id)
    }
    const selection = new Set(selected)
    for (const placement of placements) {
      const { id, type, properties } = placement
      const isSelected = selection.has(id)
      const supply = type && getDefinition(type)?.visual === 'supply'
      const paintable = placement.part && canUpdatePackageAppearance(placement.part)
      const appearance = supply ? typeof properties?.current_limit_a === 'number'
        : paintable ? Object.fromEntries(Object.entries(properties ?? {}).filter(([key]) => !paintProperties.has(key))) : properties
      const signature = JSON.stringify([type, appearance, placement.part?.id, placement.part?.revision,
        placement.flexible?.geometry, placement.rigid])
      let entry = placementsById.get(id)
      if (entry?.signature !== signature) {
        if (entry) { entry.model.removeFromParent(); disposeObject(entry.model) }
        const model = type ? buildComponentVisual({ id, type, properties }, placement.part) : undefined
        const marker = model ?? new Mesh(new SphereGeometry(.12, 12, 8), new MeshBasicMaterial({ color: '#71afe7' }))
        if (model && placement.flexible) drawFlexibleFootprint(model, placement.flexible.part, placement.flexible.geometry)
        if (model && placement.part && placement.rigid) {
          updateRigidPackageInsertion(model, placement.part, placement.rigid.boardType, placement.rigid.contacts)
        }
        marker.userData.id = id
        marker.userData.assemblyId = id
        marker.userData.assemblyBoard = type ? !!getBreadboardTopology(type) : false
        root.add(marker)
        entry = { placement, model: marker, signature, selected: false }
        placementsById.set(id, entry)
      } else if (paintable && entry?.model instanceof Group && placement.part &&
        JSON.stringify(entry.placement.properties) !== JSON.stringify(properties)) {
        updatePackageAppearance(entry.model, { properties }, placement.part)
      }
      if (!entry) continue
      entry.placement = placement
      const marker = entry.model
      if (supply && marker instanceof Group) applyPowerSupplyControls(marker, properties)
      const [x, y, z] = placement.position.map(value => value * MM_TO_WORLD)
      if (placement.transform) {
        const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = placement.transform
        marker.matrixAutoUpdate = false
        marker.matrix.set(xx, xy, xz, x, yx, yy, yz, y, zx, zy, zz, z, 0, 0, 0, 1)
        marker.matrixWorldNeedsUpdate = true
      } else {
        marker.matrixAutoUpdate = true
        marker.position.set(x, y, z)
      }
      if (entry.selected === isSelected) continue
      entry.selected = isSelected
      if (marker instanceof Group) {
        if (isSelected) {
          const outline = createSelectionOutline(marker)
          marker.add(outline)
          entry.outline = outline
        } else if (entry.outline) {
          entry.outline.removeFromParent()
          disposeObject(entry.outline)
          entry.outline = undefined
        }
      } else if (marker instanceof Mesh && marker.material instanceof MeshBasicMaterial) {
        marker.material.color.set(isSelected ? '#f1cd77' : '#71afe7')
      }
    }
  }

  function pick(ray: Raycaster, ignored: (object: Object3D) => boolean): string | undefined {
    let object: Object3D | null | undefined = ray.intersectObjects(root.children, true)
      .find(hit => !ignored(hit.object))?.object
    while (object && object.parent !== root) object = object.parent
    return object?.userData.assemblyId
  }

  function pickEndpoint(ray: Raycaster, ignored: (object: Object3D) => boolean): AssemblyEndpoint | undefined {
    const opaque = root.children.filter(object => placementsById.get(object.userData.assemblyId)?.placement.type !== 'LABEL')
    const hit = ray.intersectObjects(opaque, true).find(entry => !ignored(entry.object))
    if (!hit) return
    let owner = hit.object
    while (owner.parent && owner.parent !== root) owner = owner.parent
    const instance = owner.userData.assemblyId as string | undefined
    if (!instance) return
    if (hit.instanceId !== undefined && hit.object.userData.breadboardSockets) {
      const contact = hit.object.userData.contactIds?.[hit.instanceId] as string | undefined
      if (contact) return { kind: 'contact', instance, contact }
    }
    let target: Object3D | null = hit.object
    while (target && target !== owner) {
      if (target.userData.kind === 'port') {
        const port = String(target.userData.endpoint).slice(instance.length + 1)
        if (port) return { kind: 'port', instance, port }
      }
      target = target.parent
    }
  }

  function pickSupplyControl(ray: Raycaster, ignored: (object: Object3D) => boolean) {
    const hit = ray.intersectObjects(root.children, true).find(entry => !ignored(entry.object))
    for (let object = hit?.object; object && object !== root; object = object.parent ?? undefined) {
      if (object.userData.kind === 'control') {
        return { id: object.userData.id as string, control: object.userData.control as SupplyControl }
      }
    }
  }

  function pickContactControl(ray: Raycaster, ignored: (object: Object3D) => boolean): ContactControlHit | undefined {
    const hit = ray.intersectObjects(root.children, true).find(entry => !ignored(entry.object))
    let property: ContactControlHit['property'] | undefined
    for (let object = hit?.object; object && object !== root; object = object.parent ?? undefined) {
      property ??= object.userData.contactControl
      if (property && object.userData.assemblyId) return { id: object.userData.assemblyId, property }
    }
  }

  function previewSupplyControl(id: string, control: SupplyControl, value: number | boolean) {
    const entry = placementsById.get(id)
    const type = entry?.placement.type
    if (!(entry?.model instanceof Group) || !type || getDefinition(type)?.visual !== 'supply') return false
    const patch = control === 'current_limit_a' && entry.model.userData.requestedCurrentLimit
      ? { current_limit_a: value } : supplyControlPatch(type, control, value)
    applyPowerSupplyControls(entry.model, { ...entry.placement.properties, ...patch })
    return true
  }

  function translate(id: string, origin: Vector3, delta: Vector3): boolean {
    if (!placementsById.has(id)) return false
    for (const { placement, model } of dependentPlacements(id)) {
      const initial = placement.id === id ? origin : new Vector3(...placement.position).multiplyScalar(MM_TO_WORLD)
      const position = initial.clone().add(delta)
      if (model.matrixAutoUpdate) model.position.copy(position)
      else {
        model.matrix.setPosition(position)
        model.matrixWorldNeedsUpdate = true
      }
    }
    return true
  }
  function rotate(id: string, radians: number) {
    const entry = placementsById.get(id)
    if (!entry?.placement.transform) return false
    const yaw = new Matrix4().makeRotationY(radians)
    const pivot = new Vector3(...entry.placement.position).multiplyScalar(MM_TO_WORLD)
    for (const { model, placement } of dependentPlacements(id)) {
      const transform = placement.transform
      if (!transform) continue
      const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = transform
      const position = new Vector3(...placement.position).multiplyScalar(MM_TO_WORLD)
      position.sub(pivot).applyMatrix4(yaw).add(pivot)
      model.matrix.set(xx, xy, xz, 0, yx, yy, yz, 0, zx, zy, zz, 0, 0, 0, 0, 1)
      model.matrix.premultiply(yaw).setPosition(position)
      model.matrixWorldNeedsUpdate = true
    }
    return true
  }
  function dependentPlacements(id: string) {
    return [...placementsById.values()].filter(({ placement }) => {
      let instance: string | null | undefined = placement.id
      while (instance) {
        if (instance === id) return true
        instance = placementsById.get(instance)?.placement.parent
      }
      return false
    })
  }
  function getModel(id: string) {
    const model = placementsById.get(id)?.model
    return model instanceof Group ? model : undefined
  }
  function endpointPosition(endpoint: AssemblyEndpoint): Vector3 | null {
    const entry = placementsById.get(endpoint.instance)
    if (!entry) return null
    const { placement, model } = entry
    if (endpoint.kind === 'contact') {
      const contact = placement.type && getBreadboardContact(placement.type, endpoint.contact)
      return contact ? model.localToWorld(new Vector3(...contact.localPosition)) : null
    }
    const type = placement.type
    const definition = type && getDefinition(type)
    const port = definition && definition.ports.find(candidate => candidate.id === endpoint.port)
    const anchor = model.userData.resolvedPinAnchors?.[endpoint.port] as [number, number, number] | undefined
    const pin = placement.part?.package.pins.find(candidate => candidate.id === endpoint.port)?.positionMm
    if (anchor) return model.localToWorld(new Vector3(...anchor))
    if (type && port) return model.localToWorld(portAnchor(type, port))
    return pin ? model.localToWorld(new Vector3(pin.x, pin.y, pin.z).multiplyScalar(MM_TO_WORLD)) : null
  }

  function framePosition(instance: string, point: readonly [number, number, number]): Vector3 | null {
    const frame = placementsById.get(instance)?.model
    return frame?.localToWorld(new Vector3(...point).multiplyScalar(MM_TO_WORLD)) ?? null
  }

  function routingPose(id: string): SceneComponent | null {
    const entry = placementsById.get(id)
    const type = entry?.placement.type
    if (!entry || !type) return null
    const position = entry.model.getWorldPosition(new Vector3())
    const matrix = entry.model.matrixWorld.elements
    const rotation = Math.atan2(matrix[8], matrix[10]) * 180 / Math.PI
    return { id, type, position, rotation }
  }

  const parentOf = (id: string) => placementsById.get(id)?.placement.parent
  return { root, show, pick, pickEndpoint, pickSupplyControl, pickContactControl, previewSupplyControl, translate, rotate, dependentPlacements, getModel, endpointPosition, framePosition, routingPose, parentOf }
}
