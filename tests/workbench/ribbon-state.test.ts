import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia,setActivePinia } from 'pinia'
import { useUiStore } from '../../src/stores/workbench/ui'
import { useNativeWorkbench } from '../../src/composables/workbench/useNativeWorkbench'
import { projection } from '../application/nativeProjectFixtures'
import { useWorkspaceStore } from '../../src/stores/workbench/workspace'

test('top-level Ribbon tabs have independent state and preserve native document intent, selection and zoom',()=>{
  setActivePinia(createPinia())
  const ui=useUiStore(),native=useNativeWorkbench(),workspace=useWorkspaceStore()
  workspace.setTool('move');workspace.selectedModuleId='kept-selection'
  const selected={documentId:'circuit',revision:2,graph:projection()}
  native.selectSavedCircuit(selected)
  const drawing={kind:'schematic' as const,sheets:[],symbols:[],points:[],wires:[]}
  let edits=0
  native.setSchematic('main',drawing,()=>{edits++})
  const editor=JSON.stringify(workspace.$state)
  assert.equal(ui.activeRibbonTab,'component')
  ui.activeRibbonGroup='logic';ui.selectRibbonTab('run')
  assert.equal(ui.activeRibbonGroup,null);assert.equal(ui.activeRibbonTab,'run')
  assert.deepEqual(native.savedCircuit.value,selected);assert.equal(native.nativeSchematic.value,drawing)
  assert.equal(edits,0);assert.equal(JSON.stringify(workspace.$state),editor)
  ui.selectRibbonTab('component');assert.equal(ui.activeRibbonGroup,null)
})

test('selecting a tab expands the one common Ribbon without toggling an already expanded tab',()=>{
  setActivePinia(createPinia());const ui=useUiStore()
  ui.toggleComponentToolbar();assert.equal(ui.componentToolbarCollapsed,true)
  ui.selectRibbonTab('run');assert.equal(ui.componentToolbarCollapsed,false)
  ui.selectRibbonTab('run');assert.equal(ui.componentToolbarCollapsed,false)
  assert.equal(ui.drawerInsets.top,96)
  ui.toggleRibbon('logic');assert.equal(ui.activeRibbonGroup,null,'hidden Component groups cannot open palettes')
})
