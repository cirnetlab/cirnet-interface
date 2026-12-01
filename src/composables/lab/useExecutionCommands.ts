import { computed,inject,onBeforeUnmount,provide,ref,type InjectionKey } from 'vue'
import { useStationStore } from '../../stores/lab/station'
import { useExperimentStore } from '../../stores/lab/experiment'
import { useInstrumentStore } from '../../stores/lab/instrument'
import { useAuthStore } from '../../stores/auth'
import { hasOperation } from '../../services/api/operations'
import { useNativeWorkbench } from '../workbench/useNativeWorkbench'

/** Ribbon and monitor share the workspace-owned execution commands. */
function createExecutionCommands(){
  const station=useStationStore(),experiment=useExperimentStore()
  const instrument=useInstrumentStore(),auth=useAuthStore()
  const {savedCircuit}=useNativeWorkbench()
  const preparing=ref(false)
  let disposed=false
  onBeforeUnmount(()=>{disposed=true})
  const canRun=computed(()=>!preparing.value&&!auth.pending&&station.canExecute&&!experiment.busy&&(
    station.mode==='simulation'
      ? hasOperation('createVirtualExperiment')&&!!savedCircuit.value
      : hasOperation('createPhysicalExperiment')&&!!experiment.assignmentId
  ))
  const primaryLabel=computed(()=>experiment.canStop?'Stop':'Run')
  const primaryDisabled=computed(()=>!experiment.canStop&&!canRun.value)
  const blockedReason=computed(()=>{
    if(auth.pending)return 'Checking the current account.'
    if(experiment.error||station.error)return experiment.error || station.error || ''
    if(!station.canExecute)return 'Select an available station.'
    if(station.mode==='simulation'&&!savedCircuit.value)return 'Select or save a native circuit revision in Virtual Digital.'
    if(station.mode==='hardware'&&!experiment.assignmentId)return 'Select an assignment for physical execution.'
    return 'Execution is unavailable for the selected station.'
  })
  async function run(){
    if(disposed||preparing.value||!canRun.value)return false
    const target=station.executionTarget
    if(!target?.capabilities)return false
    const circuit=savedCircuit.value, assignment=experiment.assignmentId
    preparing.value=true
    try{
      const configuration=instrument.preRunConfiguration(target.capabilities)
      instrument.configurationError=null
      const body={
        station_id:target.station_id,
        ...(assignment?{assignment_id:assignment}:{}),
        ...(circuit?{circuit_document_id:circuit.documentId,circuit_revision:circuit.revision}:{}),
        ...configuration,
      }
      preparing.value=false
      return target.mode==='simulation'
        ? await experiment.runVirtualDocument(target,body)
        : await experiment.runPhysical(target,body)
    }catch(error){
      instrument.configurationError=error instanceof Error?error.message:'Instrument configuration is invalid.'
      return false
    }finally{preparing.value=false}
  }
  async function stop(){
    if(disposed)return
    // Once Create is sent the existing lifecycle must receive/reconcile its
    // identity and stop that owned execution; never abort or replay Create.
    await experiment.stop()
  }
  async function primaryAction(){return primaryLabel.value==='Run'?run():stop()}
  return {preparing,canRun,primaryLabel,primaryDisabled,blockedReason,run,stop,primaryAction}
}
export type ExecutionCommands=ReturnType<typeof createExecutionCommands>
const commandsKey=Symbol.for('cirnet:workspace-execution') as InjectionKey<ExecutionCommands>
export function provideExecutionCommands():ExecutionCommands {
  const commands=createExecutionCommands();provide(commandsKey,commands);return commands
}
export function useExecutionCommands():ExecutionCommands
export function useExecutionCommands(optional:true):ExecutionCommands|undefined
export function useExecutionCommands(optional=false):ExecutionCommands|undefined {
  const commands=inject(commandsKey)
  if(!commands&&!optional)throw new Error('Run controls require the workspace shell execution owner.')
  return commands
}
