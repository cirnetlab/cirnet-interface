type SchematicPosition = [string, string]
type LogicLevel = 'low' | 'high'
type Position3 = [number, number, number]
interface NativeTransform {
  translation_mm: Position3
  rotation_xyzw: [number, number, number, number]
  scale: Position3
}

export interface NativeSchematic {
  kind: 'schematic'
  sheets: { id: string; name: string }[]
  symbols: (Pick<NativeComponentVariant, 'library' | 'component' | 'revision' | 'variant'> & {
    instance: string; placement: string; reference: string; sheet: string; position: SchematicPosition
  })[]
  points: { id: string; sheet: string; position: SchematicPosition }[]
  wires: { id: string; sheet: string; start: string; end: string; bends: SchematicPosition[] }[]
  memory_instances?: { id: string; reference: string }[] | null
  memory_slots?: { instance: string; slot: string; editable: boolean; bytes: number[] | null }[] | null
  initial_inputs?: { instance: string; pin: string; value: LogicLevel }[] | null
  initial_controls?: { instance: string; control: string; value: string }[] | null
}

export interface NativeAssembly {
  kind: 'assembly'
  placements: {
    id: string
    name: string
    position: Position3
    local_pose: NativeTransform
    movable: boolean
    transform?: readonly [number,number,number,number,number,number,number,number,number]
    component?: { id: string; revision: string; library: string; variant: string } | null
    board?: { id: string; revision: string; library: string } | null
    physical?: boolean
    package?: { id: string; revision: string } | null
    profile?: { id: string; revision: string } | null
    mount?: {
      board: string
      mode: 'rigid' | 'flexible'
      contacts: { terminal: string; contact: string }[]
      leads?: { terminal: string; control_points_mm: Position3[] }[]
    } | null
  }[]
}

export type NativePhysicalEndpoint =
  | { kind: 'port'; instance: string; port: string }
  | { kind: 'contact'; board: string; contact: string }

export interface NativeBoardChoice {
  library: string
  board: string
  revision: string
  contacts: string[]
  catalog_contacts: Record<string, string> | null
}
export type NativeAssemblyPlacement =
  | (Pick<NativeBoardChoice, 'library' | 'board' | 'revision'> & { kind: 'board'; instance: string; translation_mm: Position3 })
  | { kind: 'component'; instance: string; schematic_instance: string; translation_mm: Position3 }
  | { kind: 'rigid_mount'; instance: string; board: string; anchor: string; quarter_turns: number }
  | {
    kind: 'flexible_mount'; instance: string; board: string; profile: string; profile_revision: string
    transform: NativeTransform
    routes: { terminal: string; contact: string; control_points_mm: Position3[] }[]
  }

export interface NativeComponentVariant {
  library: string
  component: string
  revision: string
  variant: string
  name: string
  library_name: string
  inputs: string[]
  controls: { id: string; width: number }[]
}

type NativeComponentPlacement = Pick<NativeComponentVariant, 'library' | 'component' | 'revision' | 'variant'> & {
  instance: string
  reference: string
  sheet: string
  position_nm: [number, number]
}

export type DesignEdit =
  | { kind: 'move_symbol'; instance: string; placement: string; delta_nm: [number, number] }
  | { kind: 'connect_points'; start: string; end: string; wire: string }
  | { kind: 'move_instance'; instance: string; delta_mm: Position3 }
  | { kind: 'set_memory_bytes'; instance: string; slot: string; bytes: number[] }
  | { kind: 'set_initial_input'; instance: string; pin: string; value: LogicLevel | null }
  | { kind: 'set_initial_control'; instance: string; control: string; value: string | null }
  | { kind: 'place_component'; placement: NativeComponentPlacement }
  | { kind: 'remove_component'; instance: string }
  | { kind: 'remove_assembly_instance'; instance: string }
  | { kind: 'remove_physical_link'; link: string }
