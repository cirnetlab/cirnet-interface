import type { CaptureConfiguration, ClockConfiguration, ExperimentRecord, GeneratorConfiguration, TestVector } from '@cirnet/contracts/dto'

/** Common create intent. Each v3 operation validates its own admission requirements. */
export interface ExperimentInput {
  station_id: string
  assignment_id?: string
  circuit_document_id?: string
  circuit_revision?: number
  capture_config?: CaptureConfiguration
  clock_config?: ClockConfiguration
  generator_config?: GeneratorConfiguration[]
  test_vectors?: TestVector[]
}
export type Experiment = ExperimentRecord
export type ExperimentState = 'idle' | ExperimentRecord['state']
