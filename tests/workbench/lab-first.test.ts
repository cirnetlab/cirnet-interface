import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { createApiClient, configureApiClient } from '../../src/services/api/client'
import { createExperimentsApi, parseExperiment } from '../../src/services/api/experiments'
import { createStationsApi } from '../../src/services/api/stations'
import { parseServerEvent } from '../../src/services/websocket/events'
import { useExperimentStore } from '../../src/stores/lab/experiment'
import type { StationDescriptor } from '../../src/types/station'
import { useStationStore } from '../../src/stores/lab/station'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { useInstrumentStore } from '../../src/stores/lab/instrument'
import { useProjectStore } from '../../src/stores/documents/projects'
import { nextTick } from 'vue'
import { loadSfc,mountSfc } from '../helpers/vueSfc'
import { captureFixture, captureResponse, deferred } from '../helpers/capture'
import { stationFixture, runningExperiment } from '../helpers/station'
import {instrumentFetcher} from '../helpers/instruments'
import { bindLabApplication } from '../helpers/labApplication'
import { mountExecutionPanel } from '../helpers/executionPanel'
import { circuitPage, nativeTarget, projection, remoteCircuit, remoteProject } from '../application/nativeProjectFixtures'

function target():StationDescriptor {
  return stationFixture()
}

beforeEach(() => {setActivePinia(createPinia());bindLabApplication()})
afterEach(() => configureApiClient({}))
const request = { station_id: 'v1', circuit_document_id: 'd1', circuit_revision: 7 }
const createPath = '/api/v3/experiments'
const physicalPath = '/api/v3/physical-experiments'

function record(state='COMPLETE', revision=10) {
  return { schema_version:'1.0', experiment_id:'e1', circuit_id:'c1', station_id:'v1', assignment_id:null,
    mode:'simulation',state,state_history:['CREATED',state],revision,queue_position:null,lease_expires_at:null,
    error_code:null, execution_decision:{schema_version:'1.0',decision:'RUN_NORMAL',reasons:[]},
    safety_verification:{schema_version:'1.0',status:'SAFE',issues:[]},
    topology_verification:{schema_version:'1.0',status:'MISMATCH',issues:['wrong safe IC']},
    functional_verification:{schema_version:'1.0',status:'FAIL',issues:['wrong output']},
    capture:captureFixture('L.IN','capture-1').metadata,
  }
}

test('API accepts independent safety/topology/function and digital capture metadata without samples',async()=>{
  const client=createApiClient({fetcher:async()=>Response.json(record())})
  const value=await createExperimentsApi(client).get('e1') as unknown as ReturnType<typeof record>
  assert.equal(value.safety_verification.status,'SAFE')
  assert.equal(value.topology_verification.status,'MISMATCH')
  assert.equal(value.functional_verification.status,'FAIL')
  assert.equal(value.capture.capture_id,'capture-1')
  assert.equal('samples' in value.capture,false)
})

test('API rejects invalid nested enum, version and capture metadata',async()=>{
  for(const value of [ {...record(),schema_version:'future'},
    {...record(),safety_verification:{schema_version:'1.0',status:['SAFE'],issues:[]}},
    {...record(),capture:{...record().capture,available:true,payload_ref:null}},
    {...record(),capture:{...record().capture,samples:[{signal:'L.IN',time_ns:0,value:2}]}}]) {
    const api=createExperimentsApi(createApiClient({fetcher:async()=>Response.json(value)}))
    await assert.rejects(api.get('e1'),(e:unknown)=>e instanceof Error && 'code' in e && e.code==='INVALID_RESPONSE')
  }
})

test('lifecycle websocket event validates the same response contract',()=>{
  const envelope={type:'experiment.updated',protocol_version:'1.0',stream_id:'stream-1',sequence:1,aggregate_id:'e1',aggregate_revision:record().revision}
  const event=parseServerEvent({...envelope,experiment:record()})
  assert.equal(event?.type,'experiment.updated')
  assert.equal(parseServerEvent({...envelope,experiment:{...record(),revision:'10'}}),null)
})

test('station capability is validated instead of trusting a ready descriptor',async()=>{
  const api=createStationsApi(createApiClient({fetcher:async()=>Response.json([
    {station_id:'v1',mode:'simulation',state:'ready',capabilities:{available:'yes'}}])}))
  await assert.rejects(api.list(),(e:unknown)=>e instanceof Error && 'code' in e && e.code==='INVALID_RESPONSE')
})

test('experiment store rejects stale HTTP records after a newer lifecycle event',()=>{
  const store=useExperimentStore() as unknown as {receive(value:unknown):void;activeId:string|null;active:ReturnType<typeof record>|null}
  assert.equal(typeof store.receive,'function','lifecycle reducer missing')
  store.activeId='e1'; store.receive(record('COMPLETE',20)); store.receive(record('RUNNING',10))
  assert.equal(store.active?.state,'COMPLETE')
  assert.equal(store.active?.revision,20)
})

test('physical Create and shared Run/Stop use canonical endpoints and encode the experiment identifier',async()=>{
  const calls:{url:string;method:string;body:unknown}[]=[]
  const api=createExperimentsApi(createApiClient({fetcher:async(url,options)=>{
    calls.push({url:String(url),method:options?.method ?? '',body:options?.body?JSON.parse(String(options.body)):null})
    return Response.json(record('QUEUED',2),{status:String(url)===physicalPath?201:200})
  }}))
  const body = { ...request, assignment_id: 'and-lab' }
  await api.create(body); await api.run('e/1'); await api.stop('e/1')
  assert.deepEqual(calls,[
    {url:physicalPath,method:'POST',body},
    {url:'/api/experiments/e%2F1/run',method:'POST',body:null},
    {url:'/api/experiments/e%2F1/stop',method:'POST',body:null},
  ])
})

test('run actions refuse unavailable execution capability before any request',async()=>{
  let requests=0
  configureApiClient({fetcher:async()=>{requests++;return Response.json(record('CREATED',0))}})
  const unavailable=target(); unavailable.capabilities!.virtual_digital=false
  const store=useExperimentStore()
  assert.equal(await store.runVirtualDocument(unavailable,request),false)
  assert.equal(requests,0)
})

test('generator maps CH2 configuration and rejects unknown preview waveforms',async()=>{
  const bodies:unknown[]=[]
  configureApiClient({fetcher:instrumentFetcher(bodies)})
  const instrument=useInstrumentStore()
  const generatorTarget=target(); generatorTarget.capabilities!.instrument_capabilities.generator={channels:2,runtime_reconfiguration_supported:true}
  const station=useStationStore();station.setStations([generatorTarget]);station.setEventsConnected(true)
  const experiment=useExperimentStore();experiment.activeId='e1';experiment.receive(runningExperiment());experiment.controlledExperimentId='e1'
  await instrument.configureGenerator('e1',2,true)
  assert.deepEqual(bodies,[{configuration:{channel:2,waveform:'SQUARE',frequency_hz:1000,amplitude_vpp:1,offset_v:0,phase_degrees:0,enabled:true}}])
  instrument.generator.channel2.waveform='unsupported'
  await assert.rejects(instrument.configureGenerator('e1',2,true),/Unsupported generator waveform/)
  assert.equal(bodies.length,1)
})

test('Stop during creation attaches its late identity only to request safe cleanup without dispatching Run',async()=>{
  const dispatched=deferred<void>(), reply=deferred<Response>()
  const requests:string[]=[]
  configureApiClient({fetcher:async url=>{
    requests.push(String(url))
    if(String(url).endsWith('/stop'))return Response.json(record('COMPLETE',4))
    dispatched.resolve()
    return reply.promise
  }})
  const store=useExperimentStore()
  const pending=store.runVirtualDocument(target(),request)
  await dispatched.promise
  await store.stop()
  reply.resolve(Response.json(record('CREATED',0),{status:201}))
  await pending
  assert.equal(store.activeId,'e1'); assert.equal(store.pending,false);assert.equal(store.busy,false)
  assert.deepEqual(requests,[createPath,'/api/experiments/e1/stop'])
})

test('session teardown cancels pending Stop and rejects its late prior-principal response',async()=>{
  const response=deferred<Response>(), dispatched=deferred<AbortSignal>()
  configureApiClient({fetcher:async(_url,options)=>{dispatched.resolve(options!.signal!);return response.promise}})
  const store=useExperimentStore();store.activeId='e1';store.receive(runningExperiment())
  const pending=store.stop(), signal=await dispatched.promise
  store.cancelPending();store.$reset()
  assert.equal(signal.aborted,true)
  response.resolve(Response.json({...runningExperiment('COMPLETE'),revision:2,lease_expires_at:null}))
  await pending
  assert.deepEqual(store.experiments,[]);assert.equal(store.activeId,null)
})

test('starting a new experiment detaches the previous capture before late lifecycle events arrive',async()=>{
  const store=useExperimentStore(), instrument=useInstrumentStore(), created=deferred<Response>()
  store.activeId='e1';store.receive(record())
  configureApiClient({fetcher:async(url)=>String(url).endsWith('/run')
    ?Response.json({...record('QUEUED',2),experiment_id:'e2',capture:null})
    :created.promise})
  const pending=store.runVirtualDocument(target(),{...request,circuit_document_id:'d2'})
  assert.equal(instrument.captureMetadata,null)
  store.receive(record('COMPLETE',20))
  try {assert.equal(instrument.captureMetadata,null,'late old experiment must not restore its capture during creation')}
  finally {
    created.resolve(Response.json({...record('CREATED',0),experiment_id:'e2',capture:null},{status:201}))
    await pending
  }
  assert.equal(store.activeId,'e2');assert.equal(instrument.captureMetadata,null)
})

test('physical admission submits the assignment identity directly to Remote',async()=>{
  const bodies:unknown[]=[]
  configureApiClient({fetcher:async(url,options)=>{
    if(options?.body) bodies.push(JSON.parse(String(options.body)))
    const state=String(url).endsWith('/run')?'QUEUED':'CREATED'
    return Response.json({...record(state,state==='CREATED'?0:2),mode:'hardware',assignment_id:'a1'},{status:String(url)===physicalPath?201:200})
  }})
  const hardware=stationFixture('v1','hardware');hardware.capabilities={...hardware.capabilities!,virtual_digital:false,physical_digital:true,
    physical_execution_slots:1,topology_scan_supported:true,safety_gate_supported:true,guarded_run_supported:true}
  const store=useExperimentStore();store.assignmentId='a1'
  assert.equal(await store.runPhysical(hardware,{station_id:'v1',assignment_id:'a1'}),true)
  assert.deepEqual(bodies,[{station_id:'v1',assignment_id:'a1'}])
  assert.equal(store.state,'QUEUED')
})

test('Run Ribbon submits the selected saved revision while native authoring moves forward independently',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  bindLabApplication(pinia)
  const projects=useProjectStore(),native=useNativeWorkbench(),experiment=useExperimentStore(),station=useStationStore()
  projects.setPrincipal('owner');station.setStations([target()]);station.setEventsConnected(true)
  const document=remoteCircuit({revision:7}), calls:string[]=[], bodies:Record<string,unknown>[]=[]
  const next={...nativeTarget,documentRevision:'f'.repeat(64)}
  configureApiClient({fetcher:async(url,options)=>{
    const path=String(url)
    if(path==='/api/projects/p1')return Response.json(remoteProject())
    if(path==='/api/v3/projects/p1/circuits?limit=50')return circuitPage([document])
    if(path==='/api/v3/circuits/d1')return Response.json(document)
    calls.push(path)
    if(path===createPath)bodies.push(JSON.parse(String(options?.body)))
    else assert.equal(path,'/api/experiments/e1/run')
    return Response.json(record(path===createPath?'CREATED':'QUEUED',path===createPath?0:2),{status:path===createPath?201:200})
  }})
  assert.equal(await projects.selectProject('p1'),true)
  assert.equal(await projects.openDocument('d1'),true)
  native.selectReferenceSource(Symbol(),next)
  const schematic={kind:'schematic' as const,sheets:[],symbols:[],points:[],wires:[]}
  native.setSchematic('edited-native-drawing',schematic)
  const mounted=mountExecutionPanel(await loadSfc('components/workbench/execution/RunRibbonPanel.vue'),pinia)
  try {
    const run=mounted.find('button','aria-label','Run')
    assert.equal(run.props.disabled,false)
    assert.equal(await (run.props.onClick as ()=>Promise<boolean>)(),true)
    await nextTick()
    assert.deepEqual(calls,[createPath,'/api/experiments/e1/run'])
    assert.deepEqual(bodies,[{...request,capture_config:{signals:[],duration_ns:1_000_000}}])
    assert.equal(experiment.executionState,'QUEUED')
    assert.equal(mounted.find('button','aria-label','Stop').props.disabled,false)
    assert.equal(native.nativeSchematic.value,schematic)
    assert.deepEqual(native.savedCircuit.value,{documentId:'d1',revision:7,graph:projection()})
  }finally{mounted.app.unmount();projects.dispose();experiment.cancelPending()}
})

test('independent safety topology function states and real trace render in existing windows',async()=>{
  const pinia=createPinia();setActivePinia(pinia)
  bindLabApplication(pinia)
  const experiment=useExperimentStore();experiment.activeId='e1';experiment.receive(record())
  configureApiClient({fetcher:async(url)=>{
    assert.equal(String(url),'/api/captures/capture-1/payload')
    return captureResponse(captureFixture('L.IN','capture-1').binary)
  }})
  const status=mountSfc(await loadSfc('components/workbench/execution/SimulationStatusBar.vue'),pinia)
  const inspector=mountSfc(await loadSfc('components/editor/InspectorWindow.vue'),pinia)
  const monitor=mountExecutionPanel(await loadSfc('components/instruments/SignalMonitorWindow.vue'),pinia)
  await useInstrumentStore().ensureCaptureLoaded(); await nextTick()
  for(const [kind,value] of [['safety','SAFE'],['topology','MISMATCH'],['function','FAIL']]) {
    const section=inspector.find('section','aria-label',kind+' verification')
    assert.ok(section,kind+' verification must remain accessible in Inspector')
    assert.equal(section.props['data-status'],value)
  }
  for(const text of ['SAFETY','SAFE','TOPOLOGY','MISMATCH','FUNCTION','FAIL']) assert.ok(inspector.text().includes(text),text)
  for(const text of ['SAFETY','TOPOLOGY','FUNCTION']) assert.equal(status.text().includes(text),false,'Verification badges must be absent from the footer')
  for(const label of ['Run','Stop','Pause','Step']) assert.equal(status.find('button','aria-label',label),undefined,'Execution belongs to the Run Ribbon')
  for(const className of ['execution-buttons','simulation-state','mode-control','verification-status','count-status','connection-status']) {
    assert.equal(status.all().some(node=>String(node.props.class??'').split(/\s+/).includes(className)),false,'Removed footer node: '+className)
  }
  assert.ok(monitor.all().some(node=>node.tag==='path'&&node.props['data-signal']==='L.IN'),'observed trace is missing')
  assert.ok(monitor.text().includes('simulation'))
  assert.equal(useInstrumentStore().capture?.samples[0].value,'X')
  status.app.unmount();inspector.app.unmount();monitor.app.unmount()
})
