import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPinia,setActivePinia} from 'pinia'
import {nextTick} from 'vue'
import {useInstrumentStore} from '../../src/stores/lab/instrument'
import {useStationStore} from '../../src/stores/lab/station'
import {useNativeWorkbench} from '../../src/composables/workbench/useNativeWorkbench'
import type {DesignEdit,NativeSchematic} from '../../src/components/workbench/execution/nativeDesign'
import {useAssignmentStore} from '../../src/stores/documents/assignments'
import {configureApiClient} from '../../src/services/api/client'
import {stationFixture} from '../helpers/station'
import {loadSfc,mountSfc,dispatch,type HostNode} from '../helpers/vueSfc'

// Native input changes its displayed value before change commits the edit.
// Exercise the compiled component and Vue renderer across an unrelated update.
function type(node:HostNode,value:string){
 node.props.value=value
 if(typeof node.props.onInput==='function')dispatch(node,'onInput',value)
}
const flush=async()=>{for(let n=0;n<6;n++)await new Promise(resolve=>setTimeout(resolve,0));await nextTick()}

function supplyDocument() {
 const workbench=useNativeWorkbench()
 const initial:NativeSchematic={kind:'schematic',sheets:[{id:'main',name:'Main'}],symbols:[],points:[],wires:[],
  instances:[{id:'supply',reference:'DC1',component:'CIRNET-DC-SUPPLY',library:'cirnet-standard',revision:'r1',variant:'standard',
    parameters:[{id:'voltage',value:'0',unit:'volt'}]}],
  initial_controls:[{instance:'supply',control:'state',value:'0'}]}
 const requested:DesignEdit[]=[]
 const apply=(edit:DesignEdit)=>{requested.push(edit)}
 const show=(drawing=initial,id='drawing')=>workbench.setSchematic(id,drawing,apply)
 show()
 return {workbench,initial,requested,show}
}

test('generator numeric drafts survive acknowledgement rendering without applying output',async()=>{
 const pinia=createPinia();setActivePinia(pinia)
 const instrument=useInstrumentStore(),station=useStationStore(),target=stationFixture()
 target.capabilities!.instrument_capabilities.generator.channels=2;station.setStations([target])
 const view=mountSfc(await loadSfc('components/instruments/GeneratorWindow.vue'),pinia)
 const edits=[['frequency (Hz)','frequency','2000'],['amplitude (Vpp)','amplitude','2.5'],['offset (V)','offset','1.25'],['phase (degrees)','phase','45.5'],['duty cycle (%)','dutyCycle','25.5']] as const
 try{
  assert.equal(view.find('fieldset','class','generator-request').props.disabled,false,'Declared channels enable requested settings without enabling live output')
  const commands=JSON.stringify(instrument.generatorControl.channels)
  for(const [label,,value] of edits)type(view.find('input','aria-label','Generator '+label),value)
  assert.deepEqual([instrument.generator.frequency,instrument.generator.amplitude,instrument.generator.offset,instrument.generator.phase,instrument.generator.dutyCycle],[1000,1,0,0,50])
  instrument.generatorControl.accessError='Unrelated acknowledgement status';await nextTick()
  assert.deepEqual(edits.map(([label])=>view.find('input','aria-label','Generator '+label).props.value),['2000','2.5','1.25','45.5','25.5'])
  assert.equal(JSON.stringify(instrument.generatorControl.channels),commands)
  assert.equal(view.find('button','aria-label','Apply generator configuration').props.disabled,true)
  for(const [label,,value] of edits)dispatch(view.find('input','aria-label','Generator '+label),'onChange',value)
  await nextTick()
  assert.deepEqual([instrument.generator.frequency,instrument.generator.amplitude,instrument.generator.offset,instrument.generator.phase,instrument.generator.dutyCycle],[2000,2.5,1.25,45.5,25.5])
  assert.equal(JSON.stringify(instrument.generatorControl.channels),commands,'Editing requested values never sends or acknowledges a live output command')
  dispatch(view.find('input','aria-label','Generator frequency (Hz)'),'onChange','9007199254740993');await nextTick()
  assert.equal(instrument.generator.frequency,2000)
  assert.equal(instrument.requestedInputErrors['generator.1.frequency']?.text,'9007199254740993')
  assert.equal(view.find('button','aria-label','Apply generator configuration').props.disabled,true)
 }finally{view.app.unmount()}
})

test('supply numeric drafts survive another local property update and commit only on change',async()=>{
 const pinia=createPinia();setActivePinia(pinia)
 const {initial,requested,show}=supplyDocument(),instrument=useInstrumentStore()
 const view=mountSfc(await loadSfc('components/instruments/PowerSupplyWindow.vue'),pinia)
 try{
  const voltage=view.find('input','aria-label','Voltage setpoint'),current=view.find('input','aria-label','Requested current limit')
  const instruments=JSON.stringify(instrument.$state)
  type(voltage,'5.5');type(current,'1.25')
  assert.equal(requested.length,0)
  show({...initial,initial_controls:[{instance:'supply',control:'state',value:'1'}]});await nextTick()
  assert.deepEqual([voltage.props.value,current.props.value],['5.5','1.25'])
  dispatch(voltage,'onChange',voltage.props.value);await nextTick()
  assert.deepEqual(requested,[{kind:'set_component_parameter',instance:'supply',parameter:'voltage',value:'5.5',unit:'volt'}])
  assert.equal(current.props.value,'1.25','Committing voltage must preserve unfinished current text')
  dispatch(current,'onChange',current.props.value);await nextTick()
  assert.deepEqual(requested[1],{kind:'set_requested_current_limit',instance:'supply',ampere:'1.25'})
  dispatch(voltage,'onChange','16');await nextTick()
  assert.equal(requested.length,2)
  assert.ok(view.find('p','role','alert'))
  assert.equal(JSON.stringify(instrument.$state),instruments,'Local supply settings do not bind physical instrument control')
 }finally{view.app.unmount()}
})

test('assignment ID text survives background author status and validates only on change',async()=>{
 const pinia=createPinia();setActivePinia(pinia);const author=useAssignmentStore()
 author.setScope('teacher','INSTRUCTOR');author.newDraft('original-assignment')
 let writes=0
 configureApiClient({fetcher:async(url,options)=>{
  if(options?.method&&options.method!=='GET'){writes++;throw new Error('No assignment write is expected while editing')}
  return Response.json(String(url).includes('assignment-documents')?{schema_version:'3.0',items:[],next_cursor:null}:[])
 }})
 const view=mountSfc(await loadSfc('components/lab/AssignmentWindow.vue'),pinia)
 try{
  await flush();const input=view.find('input','aria-label','Assignment ID'),revision=author.editRevision
  type(input,'typed-assignment');author.error='Unrelated background request status';await nextTick()
  assert.equal(input.props.value,'typed-assignment')
  assert.equal(author.draft!.assignment_id,'original-assignment');assert.equal(author.editRevision,revision)
  dispatch(input,'onChange',input.props.value);await nextTick()
  assert.equal(author.draft!.assignment_id,'typed-assignment');assert.equal(author.editRevision,revision+1)
  dispatch(input,'onChange','');await nextTick()
  assert.equal(author.draft!.assignment_id,'typed-assignment');assert.equal(author.editRevision,revision+1)
  assert.ok(view.find('p','role','alert'));assert.equal(writes,0)
 }finally{view.app.unmount();author.dispose()}
})

test('generator drafts reset across equal-valued channel, document and principal scopes',async()=>{
 const pinia=createPinia();setActivePinia(pinia)
 const instrument=useInstrumentStore(),station=useStationStore(),{show}=supplyDocument(),target=stationFixture()
 instrument.setPrincipal('first')
 target.capabilities!.instrument_capabilities.generator.channels=2;station.setStations([target])
 const view=mountSfc(await loadSfc('components/instruments/GeneratorWindow.vue'),pinia)
 try{
  const frequency=()=>view.find('input','aria-label','Generator frequency (Hz)'),amplitude=()=>view.find('input','aria-label','Generator amplitude (Vpp)')
  type(frequency(),'2000');dispatch(view.find('button','aria-label','Select CH2 configuration'),'onClick');await nextTick()
  assert.equal(String(frequency().props.value),'1000')
  dispatch(view.find('button','aria-label','Select CH1 configuration'),'onClick');await nextTick()
  assert.equal(String(frequency().props.value),'1000','Returning to an unchanged channel must not revive pending text')
  type(frequency(),'3000');show(undefined,'second-drawing');await nextTick()
  assert.equal(String(frequency().props.value),'1000')
  type(frequency(),'4000');instrument.setPrincipal('second');await nextTick()
  assert.equal(String(frequency().props.value),'1000')
  type(amplitude(),'2.5');instrument.generator.frequency=2200;await nextTick()
  assert.equal(String(frequency().props.value),'2200')
  assert.equal(amplitude().props.value,'2.5','An authoritative frequency update must preserve pending amplitude')
  assert.equal(instrument.generator.amplitude,1)
  const other=stationFixture('v2');other.capabilities!.instrument_capabilities.generator.channels=2
  type(frequency(),'4400');station.setStations([target,other]);await nextTick()
  assert.equal(frequency().props.value,'4400','Refreshing the same station list must preserve pending text')
  station.selectStation('v2');await nextTick()
  assert.equal(String(frequency().props.value),'2200');assert.equal(String(amplitude().props.value),'1')
  assert.equal(view.find('button','aria-label','Apply generator configuration').props.disabled,true)
 }finally{view.app.unmount()}
})

test('supply range drafts preserve one-action history, canonical Undo/Redo and scope resets',async()=>{
 const pinia=createPinia();setActivePinia(pinia)
 const {initial,requested,show,workbench}=supplyDocument(),instrument=useInstrumentStore()
 instrument.setPrincipal('first')
 const view=mountSfc(await loadSfc('components/instruments/PowerSupplyWindow.vue'),pinia)
 try{
  const voltage=()=>view.find('input','aria-label','Voltage setpoint'),current=()=>view.find('input','aria-label','Requested current limit'),knob=()=>view.find('input','aria-label','Current limit knob')
  type(voltage(),'6');type(knob(),'1.75');await nextTick()
  assert.equal(current().props.value,'1.75');assert.equal(requested.length,0)
  show({...initial,initial_controls:[{instance:'supply',control:'state',value:'1'}]});await nextTick()
  assert.equal(knob().props.value,'1.75');assert.equal(voltage().props.value,'6')
  dispatch(knob(),'onChange',knob().props.value);await nextTick()
  assert.deepEqual(requested,[{kind:'set_requested_current_limit',instance:'supply',ampere:'1.75'}])
  const saved={...initial,instances:initial.instances!.map(row=>({...row,requested_current_limit_ampere:'1.75'}))}
  show(saved);await nextTick()
  assert.equal(voltage().props.value,'6')
  show(initial);await nextTick()
  assert.equal(String(current().props.value),'0');assert.equal(voltage().props.value,'6')
  show(saved);await nextTick()
  assert.equal(String(current().props.value),'1.75');assert.equal(voltage().props.value,'6')
  show({...initial,instances:initial.instances!.map(row=>({...row,id:'other-supply'}))});await nextTick()
  assert.equal(String(voltage().props.value),'0');assert.equal(String(current().props.value),'0')
  type(voltage(),'7');instrument.setPrincipal('second');await nextTick()
  assert.equal(String(voltage().props.value),'0')
  type(voltage(),'8');workbench.setSchematic('other-document',undefined);await nextTick()
  assert.equal(voltage().props.value,'');assert.equal(view.find('fieldset','aria-label','Local supply setpoint controls').props.disabled,true)
 }finally{view.app.unmount()}
})

test('assignment ID typing preserves other private fields and resets on role, principal and binding changes',async()=>{
 const pinia=createPinia();setActivePinia(pinia);const author=useAssignmentStore()
 author.setScope('first','INSTRUCTOR');author.newDraft('canonical-id')
 const definition={schema_version:'3.0',assignment_id:'canonical-id',title:'Saved assignment',lab_endpoints:[],assessment_policy:'FUNCTIONAL_ONLY'}
 const document={schema_version:'3.0',assignment_id:'canonical-id',title:'Saved assignment',owner_id:'second',revision:1,published:false,published_revision:null,feedback_policy:'observed_only',created_at:1,updated_at:1,definition}
 configureApiClient({fetcher:async url=>Response.json(String(url).endsWith('/canonical-id')?document:String(url).includes('assignment-documents')?{schema_version:'3.0',items:[],next_cursor:null}:[])})
 const view=mountSfc(await loadSfc('components/lab/AssignmentWindow.vue'),pinia)
 try{
  await flush();const id=()=>view.find('input','aria-label','Assignment ID'),endpoint=()=>view.find('input','aria-label','Endpoint target')
  const revision=author.editRevision
  type(endpoint(),'PRIVATE.OUT');type(id(),'first-pending');type(id(),'second-pending');await nextTick()
  assert.equal(endpoint().props.value,'PRIVATE.OUT');assert.equal(author.editRevision,revision)
  dispatch(id(),'onChange',id().props.value);await nextTick()
  assert.equal(author.draft!.assignment_id,'second-pending');assert.equal(author.editRevision,revision+1)
  assert.equal(endpoint().props.value,'','Existing assignment-identity reset occurs once at commit')
  type(id(),'private-pending');author.setScope('second','INSTRUCTOR');author.newDraft('canonical-id');await nextTick()
  assert.equal(id().props.value,'canonical-id')
  type(id(),'role-pending');author.setScope('second','ADMIN');author.newDraft('canonical-id');await nextTick()
  assert.equal(id().props.value,'canonical-id')
  type(id(),'binding-pending');assert.equal(await author.openDocument('canonical-id',true),true);await nextTick()
  assert.equal(id().props.value,'canonical-id');assert.equal(id().props.disabled,true)
 }finally{view.app.unmount();author.dispose()}
})
