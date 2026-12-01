import type { FlexibleMountV1, FlexibleMountV2, MountBinding, Point3 } from '../../types/circuit'
import type { PhysicalDescriptor } from '../../data/partCatalog'

export type ComponentAppearance = {
  properties?: Record<string, unknown>
  mount?: MountBinding | FlexibleMountV1 | FlexibleMountV2
}

/** Properties consumed by the model builders, independent of document identity. */
export type ComponentVisual = ComponentAppearance & { id: string; type: string }

/** Pose inputs for the camera and scene reconciliation. */
export type SceneComponent = ComponentVisual & {
  position?: Partial<Point3>
  rotation?: number
  physicalDescriptor?: PhysicalDescriptor
}
