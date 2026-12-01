import { MM_TO_WORLD } from '../../../data/partCatalog'
import type { WireVisual } from '../../../types/circuit'
import { normalizeWireVisual } from '../../../wires/editing/wireRouteEditing'
import { defaultWireVisual } from '../../../wires/presentation/wireVisual'
import type { NativeJumperRoute } from './nativeDesign'

const modes = { auto: 'AUTO', free: 'FREE', orthogonal: 'ORTHOGONAL' } as const

export function readNativeJumperRoute(route: Partial<NativeJumperRoute>): WireVisual {
  const visual = defaultWireVisual()
  if (route.mode) visual.routeMode = modes[route.mode]
  if (route.color_rgb) visual.color = '#' + route.color_rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')
  if (route.diameter_mm !== undefined) visual.thickness = route.diameter_mm * MM_TO_WORLD
  if (route.height_mm !== undefined) visual.height = route.height_mm * MM_TO_WORLD
  visual.layer = route.layer
  visual.frameModuleId = route.frame
  visual.controlPoints = (route.points ?? []).map(({ position_mm: [x, y, z], frame }) => {
    const position = { x: x * MM_TO_WORLD, y: y * MM_TO_WORLD, z: z * MM_TO_WORLD }
    return frame ? { space: 'module', moduleId: frame, position } : { space: 'world', position }
  })
  return visual
}

export function nativeJumperRoute(visual: WireVisual): NativeJumperRoute {
  const route = normalizeWireVisual(visual)
  const channel = (start: number) => Number.parseInt(route.color.slice(start, start + 2), 16)
  return {
    mode: route.routeMode.toLowerCase() as NativeJumperRoute['mode'],
    color_rgb: [channel(1), channel(3), channel(5)],
    layer: route.layer,
    frame: route.frameModuleId ?? undefined,
    diameter_mm: route.thickness === undefined ? undefined : route.thickness / MM_TO_WORLD,
    height_mm: route.height === undefined ? undefined : route.height / MM_TO_WORLD,
    points: route.controlPoints.map(({ position: { x, y, z }, ...point }) => ({
      position_mm: [x / MM_TO_WORLD, y / MM_TO_WORLD, z / MM_TO_WORLD],
      frame: point.space === 'module' ? point.moduleId : undefined,
    })),
  }
}
