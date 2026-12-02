import { getPartDefinition, type PartDefinition } from '../../../data/partCatalog'
import type { NativeSchematic } from './nativeDesign'

type Instance = NonNullable<NativeSchematic['instances']>[number]
type Parameter = Instance['parameters'][number]
const passiveParameters = [
  { id: 'resistance', unit: 'ohm', property: 'resistanceOhms', multiplier: 1 },
  { id: 'capacitance', unit: 'farad', property: 'capacitanceFarads', multiplier: 1 },
  { id: 'power_rating', unit: 'watt', property: 'powerWatts', multiplier: 1 },
  { id: 'voltage_rating', unit: 'volt', property: 'voltageRatingVolts', multiplier: 1 },
  { id: 'tolerance', unit: 'ratio', property: 'tolerancePercent', multiplier: 100 },
] as const

function exactStandardPart(instance: Instance) {
  const revision = instance.revision.match(/^r([1-9]\d*)$/)
  if (instance.library === 'cirnet-standard' && revision) return getPartDefinition(instance.component, Number(revision[1]))
}

export function nativeEditableParameters(instance: Instance): Parameter[] {
  const part = exactStandardPart(instance)
  if (!part) return instance.parameters
  const declared = passiveParameters.flatMap(({ id, unit, property, multiplier }) => {
    const defaultValue = part.editor.defaults[property]
    if (typeof defaultValue !== 'number' || instance.parameters.some(authored => authored.id === id)) return []
    return [{ id, unit, value: String(defaultValue / multiplier) }]
  })
  return [...instance.parameters, ...declared]
}

export function nativePackageAppearance(part: PartDefinition, parameters: readonly Parameter[]): Record<string, number> | undefined {
  const appearance = passiveParameters.flatMap(({ id, unit, property, multiplier }) => {
    if (typeof part.editor.defaults[property] !== 'number') return []
    const authored = parameters.find(candidate => candidate.id === id && candidate.unit === unit)
    const value = Number(authored?.value) * multiplier
    return Number.isFinite(value) ? [[property, value] as const] : []
  })
  return appearance.length ? Object.fromEntries(appearance) : undefined
}
