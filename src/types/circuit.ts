import type { FlexibleMountV1, FlexibleMountV2, MountBinding, PhysicalDescriptorV1, Point3 } from '@cirnet/contracts/dto'

export type { Point3, PinContactBinding, MountBinding,
  FlexibleMountV1, FlexibleMountV2, BodyPose3D,
  WireRouteMode, WireControlPoint, WireVisual } from '@cirnet/contracts/dto'

// Display coordinates and shape parameters are scene inputs. They do not
// define document identity or an exchange contract.
export interface ComponentPose {
  id: string
  type: string
  position?: Partial<Point3>
  rotation?: number
  properties?: Record<string, unknown>
  mount?: MountBinding | FlexibleMountV1 | FlexibleMountV2
  physicalDescriptor?: PhysicalDescriptorV1
}

export interface WireIdentity { source: string; destination: string }
export interface WirePresentation extends WireIdentity { metadata?: Record<string, unknown> }
export type FlexibleMount = FlexibleMountV1 | FlexibleMountV2
export type ElectricalEndpoint =
  | { kind: 'port'; moduleId: string; portId: string }
  | { kind: 'contact'; moduleId: string; contactId: string }
