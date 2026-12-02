import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPinia,setActivePinia} from 'pinia'
import {nextTick} from 'vue'
import {useInstrumentStore} from '../../src/stores/lab/instrument'
import {useProjectStore} from '../../src/stores/documents/projects'
import { remoteProject } from '../application/nativeProjectFixtures'
import {loadSfc,mountSfc,dispatch,type HostNode} from '../helpers/vueSfc'

// A real input's DOM value changes before its change/blur handler commits.
// Vue's actual renderer must preserve that edit through unrelated updates.
function type(node:HostNode,value:string){
 node.props.value=value
 if(typeof node.props.onInput==='function')dispatch(node,'onInput',value)
}

test('capture signal text and a trailing separator survive a neighboring-field render until change',async()=>{
 const pinia=createPinia();setActivePinia(pinia);const instrument=useInstrumentStore()
 const view=mountSfc(await loadSfc('components/instruments/InstrumentConfigurationForm.vue'),pinia)
 try{
  const input=view.find('input','aria-label','Capture signals')
  type(input,'y, ');instrument.captureMaxEvents=100;await nextTick()
  assert.equal(input.props.value,'y, ')
  assert.deepEqual(instrument.captureSignals,[],'uncommitted text is a draft')
  type(input,'y, clock.OUT');instrument.captureDurationNs=40;await nextTick()
  assert.equal(input.props.value,'y, clock.OUT')
  dispatch(input,'onChange',input.props.value);await nextTick()
  assert.deepEqual(instrument.captureSignals,['y','clock.OUT'])
 }finally{view.app.unmount()}
})

test('pending numeric text survives unrelated status rendering and retains validation on change',async()=>{
 const pinia=createPinia();setActivePinia(pinia);const instrument=useInstrumentStore()
 const view=mountSfc(await loadSfc('components/instruments/InstrumentConfigurationForm.vue'),pinia)
 try{
  const input=view.find('input','aria-label','Capture duration (ns)')
  type(input,'40');instrument.configurationError='Unrelated status';await nextTick()
  assert.equal(input.props.value,'40')
  assert.equal(instrument.captureDurationNs,1_000_000)
  dispatch(input,'onChange',input.props.value);await nextTick()
  assert.equal(instrument.captureDurationNs,40)
  type(input,'9007199254740993');instrument.captureMaxEvents=100;await nextTick()
  assert.equal(input.props.value,'9007199254740993')
  dispatch(input,'onChange',input.props.value);await nextTick()
  assert.equal(instrument.captureDurationNs,40)
  assert.equal(instrument.requestedInputErrors['capture.duration_ns']?.text,'9007199254740993')
 }finally{view.app.unmount()}
})

test('uncommitted instrument text is cleared when the principal changes',async()=>{
 const pinia=createPinia();setActivePinia(pinia);const instrument=useInstrumentStore()
 instrument.setPrincipal('first')
 const view=mountSfc(await loadSfc('components/instruments/InstrumentConfigurationForm.vue'),pinia)
 try{
  type(view.find('input','aria-label','Capture signals'),'private.pending')
  type(view.find('input','aria-label','Capture duration (ns)'),'1234')
  type(view.find('input','aria-label','Trigger signal local draft'),'private.trigger')
  await nextTick();instrument.setPrincipal('second');await nextTick()
  assert.equal(view.find('input','aria-label','Capture signals').props.value,'')
  assert.equal(view.find('input','aria-label','Capture duration (ns)').props.value,'1000000')
  assert.equal(view.find('input','aria-label','Trigger signal local draft').props.value,instrument.triggerDraft.signal)
  assert.deepEqual(instrument.captureSignals,[])
 }finally{view.app.unmount()}
})

test('Remote project rename commits once and discards the old project draft on selection change',async()=>{
 const pinia=createPinia();setActivePinia(pinia)
 const projects=useProjectStore()
 projects.loadProjects=async()=>true
 projects.projects=[{...remoteProject('first'),name:'Original'},{...remoteProject('other'),name:'Other project'}]
 projects.selectedProjectId='first'
 const commits:string[]=[]
 projects.renameProject=async name=>{commits.push(name);return true}
 const view=mountSfc(await loadSfc('components/lab/ProjectManagerWindow.vue'),pinia)
 const button=()=>view.find('button','aria-label','Update project')
 try{
  const input=view.find('input','aria-label','Project name')
  type(input,'Second');type(input,'Second local edit');projects.error='Unrelated background status';await nextTick()
  assert.equal(input.props.value,'Second local edit')
  assert.equal(projects.selectedProject?.name,'Original')
  assert.deepEqual(commits,[])
  dispatch(button(),'onClick');await nextTick()
  assert.deepEqual(commits,['Second local edit'])
  type(input,'Uncommitted old project');projects.selectedProjectId='other';await nextTick()
  assert.equal(view.find('input','aria-label','Project name').props.value,'Other project')
 }finally{view.app.unmount()}
})
