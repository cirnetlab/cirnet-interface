type SchematicPosition = [string, string]
type Position3 = [number, number, number]

export interface NativeSchematic {
  kind: 'schematic'
  sheets: { id: string; name: string }[]
  symbols: { instance: string; placement: string; reference: string; sheet: string; position: SchematicPosition }[]
  points: { id: string; sheet: string; position: SchematicPosition }[]
  wires: { id: string; sheet: string; start: string; end: string; bends: SchematicPosition[] }[]
  memory_instances?: { id: string; reference: string }[] | null
  memory_slots?: { instance: string; slot: string; editable: boolean; bytes: number[] | null }[] | null
}

export interface NativeAssembly {
  kind: 'assembly'
  placements: { id: string; name: string; position: Position3; movable: boolean }[]
}

export type NativePhysicalEndpoint =
  | { kind: 'port'; instance: string; port: string }
  | { kind: 'contact'; board: string; contact: string }

export type DesignEdit =
  | { kind: 'move_symbol'; instance: string; placement: string; delta_nm: [number, number] }
  | { kind: 'connect_points'; start: string; end: string; wire: string }
  | { kind: 'move_instance'; instance: string; delta_mm: Position3 }
  | { kind: 'set_memory_bytes'; instance: string; slot: string; bytes: number[] }
