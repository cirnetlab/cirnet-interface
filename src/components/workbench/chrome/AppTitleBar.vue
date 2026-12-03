<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type NativeProjectPanel from '../execution/NativeProjectPanel.vue'
import { useUiStore } from '../../../stores/workbench/ui'
import { iconUrl } from '../../../data/ribbon'
import WorkbenchIcon from './WorkbenchIcon.vue'
import AccountMenu from '../../account/AccountMenu.vue'
import { useWorkspaceMessageStore } from '../../../stores/workbench/workspaceMessages'
import { executeFileCommand, type FileCommand, type FileMenuItem } from './fileCommands'
import { tabIndexForKey } from './workspaceCommands'
import { ribbonTabs, type RibbonTab } from '../../../config/workbenchChrome'
const props = defineProps<{ nativePanel?: InstanceType<typeof NativeProjectPanel> }>()
const ui = useUiStore()
const messages = useWorkspaceMessageStore()
const commandInput = ref<HTMLInputElement>()
const commandDialog = ref<HTMLDialogElement>()
const commandTrigger = ref<HTMLButtonElement>()
const showCommands = ref(false)
const commandQuery = ref('')
const isFullscreen = ref(false)
const supportsFullscreen = ref(false)
type SearchCommand = Pick<FileMenuItem, 'label' | 'disabled' | 'shortcut' | 'restoreFocus'> & {
  id: string
  activate: () => void
}
const visibleCommands = computed(() => {
  const entries: SearchCommand[] = [
    ...fileItems.value.map(item => ({ ...item, activate: () => fileCommand(item.id) })),
    { id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', disabled: !props.nativePanel?.canUndo, activate: () => props.nativePanel?.undoEdit() },
    { id: 'redo', label: 'Redo', shortcut: 'Ctrl+Shift+Z', disabled: !props.nativePanel?.canRedo, activate: () => props.nativePanel?.redoEdit() },
    { id: 'fit', label: 'Fit assembly', disabled: !props.nativePanel?.viewport?.hasContent, activate: () => props.nativePanel?.viewport?.fit() },
    { id: 'explorer', label: 'Toggle Project Explorer', disabled: false, activate: () => ui.toggleExplorer() },
    { id: '3d-view', label: 'Show 3D Assembly', disabled: !props.nativePanel?.canShowAssembly, activate: () => props.nativePanel?.showView('assembly') },
    { id: 'schematic-view', label: 'Show Schematic', disabled: !props.nativePanel?.canShowSchematic, activate: () => props.nativePanel?.showView('schematic') },
    { id: 'notifications', label: 'Show Notifications', disabled: false, activate: () => { ui.notificationsOpen = true } },
    { id: 'inspector', label: 'Open PropertyManager', disabled: false, restoreFocus: false, activate: () => ui.openWindow('inspector') },
    { id: 'focus', label: ui.focusRestore ? 'Exit Focus Mode' : 'Enter Focus Mode', disabled: false, activate: () => ui.toggleWorkspaceFocus() },
    { id: 'ribbon', label: ui.componentToolbarCollapsed ? 'Expand Ribbon' : 'Collapse Ribbon', disabled: false, activate: () => ui.toggleComponentToolbar() },
  ]
  entries.push(...ribbonTabs.map(tab => ({
    id: 'ribbon-' + tab.id, label: 'Open ' + tab.label + ' Ribbon', disabled: false,
    activate: () => ui.selectRibbonTab(tab.id),
  })))
  const terms = commandQuery.value.trim().toLowerCase().split(/\s+/)
  return entries.filter(item => terms.every(term => item.label.toLowerCase().includes(term)))
})
function openCommands() {
  if (showCommands.value) {
    commandInput.value?.focus()
    return
  }
  commandQuery.value = ''
  ui.notificationsOpen = false
  ui.activeRibbonGroup = null
  showCommands.value = true
  void nextTick(() => {
    commandDialog.value?.showModal()
    commandInput.value?.focus()
  })
}
function closeCommands(restore = true) {
  commandDialog.value?.close()
  showCommands.value = false
  if (restore) commandTrigger.value?.focus()
}
function runSearchCommand(item: SearchCommand) {
  if (item.disabled) return
  closeCommands(item.restoreFocus !== false)
  item.activate()
}
function runFirstCommand() {
  const first = visibleCommands.value.find(item => !item.disabled)
  if (first) runSearchCommand(first)
}
const fileItems = computed<FileMenuItem[]>(() => [
  { id: 'new', label: 'New', disabled: !!props.nativePanel?.dirty || !!props.nativePanel?.busy, shortcut: 'Ctrl+N', restoreFocus: false },
  { id: 'open', label: 'Open Project', disabled: false, shortcut: 'Ctrl+O', restoreFocus: false },
  { id: 'save', label: 'Save', disabled: !props.nativePanel?.canSave, shortcut: 'Ctrl+S' },
  { id: 'saveAs', label: 'Export Project Package', disabled: !props.nativePanel?.canExport, restoreFocus: false },
  { id: 'import', label: 'Import Projection', disabled: !props.nativePanel?.canImport, restoreFocus: false },
  { id: 'export', label: 'Restore Project Package', disabled: !props.nativePanel?.canExport },
  { id: 'history', label: 'History', disabled: false, restoreFocus: false },
  { id: 'assignment', label: 'Assignment', disabled: false, restoreFocus: false },
])
function fileCommand(id: FileCommand) {
  executeFileCommand(fileItems.value, id, command => {
    if (command === 'new') props.nativePanel?.newProject()
    if (command === 'open') props.nativePanel?.openProjectForm()
    if (command === 'save') props.nativePanel?.saveDocument()
    if (command === 'saveAs') props.nativePanel?.exportPackage()
    if (command === 'import') props.nativePanel?.importProjection()
    if (command === 'export') props.nativePanel?.restorePackage()
    if (command === 'history') ui.openWindow('history')
    if (command === 'assignment') ui.openWindow('assignments')
  })
}
defineExpose({ fileItems, fileCommand })
const focusedTab = ref<RibbonTab>(ui.activeRibbonTab)
watch(() => ui.activeRibbonTab, tab => { focusedTab.value = tab })
function selectTab(tab: RibbonTab) { focusedTab.value = tab; ui.selectRibbonTab(tab) }
function tabKey(event: KeyboardEvent) {
  const next = tabIndexForKey(event, ribbonTabs.findIndex(tab => tab.id === focusedTab.value), ribbonTabs.length)
  if (next === null) return
  event.preventDefault()
  event.stopPropagation()
  focusedTab.value = ribbonTabs[next].id
  const tablist = (event.currentTarget as HTMLElement).parentElement
  void nextTick(() => tablist?.querySelector<HTMLButtonElement>(`#workbench-tab-${focusedTab.value}`)?.focus())
}
function fullscreenChanged() { isFullscreen.value = !!document.fullscreenElement }
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    messages.publish('workspace', 'The browser could not change full screen mode.', { level: 'warning', scope: 'session' })
  }
}
function shortcuts(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  const target = event.target as HTMLElement | null
  if (typeof document !== 'undefined' && document.querySelector('.account-dialog[open]')) return
  if (key === 'q') { event.preventDefault(); openCommands(); return }
  if (target?.closest?.('.command-palette')) return
  if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
  if (!['n', 'o', 's', 'z', 'y'].includes(key)) return
  event.preventDefault()
  if (key === 'n') fileCommand('new')
  if (key === 'o') fileCommand('open')
  if (key === 's') fileCommand('save')
  if (key === 'z') { if (event.shiftKey ? props.nativePanel?.canRedo : props.nativePanel?.canUndo) event.shiftKey ? props.nativePanel?.redoEdit() : props.nativePanel?.undoEdit() }
  if (key === 'y' && props.nativePanel?.canRedo) props.nativePanel?.redoEdit()
}
onMounted(() => {
  window.addEventListener('keydown', shortcuts)
  if (typeof document === 'undefined' || !document.fullscreenEnabled || !document.documentElement?.requestFullscreen) return
  supportsFullscreen.value = true
  fullscreenChanged()
  document.addEventListener('fullscreenchange', fullscreenChanged)
})
onUnmounted(() => {
  window.removeEventListener('keydown', shortcuts)
  if (supportsFullscreen.value) document.removeEventListener('fullscreenchange', fullscreenChanged)
})
</script>
<template>
  <header class="app-titlebar">
    <div class="brand" aria-label="CIRNET LAB"><span class="brand-mark"><img :src="iconUrl('favicon')" alt="" width="38" height="38" /></span><strong><span class="brand-circuit">CIRNET</span> <span class="brand-remote">LAB</span></strong></div>
    <div class="header-command-strip">
      <div class="quick-actions" role="group" aria-label="Edit history">
      <button class="quick-file-action" aria-label="New native project" title="New native project (Ctrl+N)" @click="fileCommand('new')"><WorkbenchIcon name="new" /></button>
      <button class="quick-file-action" aria-label="Browse project files" title="Open project (Ctrl+O)" @click="fileCommand('open')"><WorkbenchIcon name="open" /></button>
      <button class="quick-file-action" aria-label="Save native document" title="Save (Ctrl+S)" :disabled="fileItems.find(item => item.id === 'save')?.disabled" @click="fileCommand('save')"><WorkbenchIcon name="save" /></button>
      <button aria-label="Undo" title="Undo (Ctrl+Z)" :disabled="!props.nativePanel?.canUndo" @click="props.nativePanel?.undoEdit()"><WorkbenchIcon name="undo" /></button>
      <button aria-label="Redo" title="Redo (Ctrl+Shift+Z)" :disabled="!props.nativePanel?.canRedo" @click="props.nativePanel?.redoEdit()"><WorkbenchIcon name="redo" /></button>
      </div>
    </div>
    <div class="project-title" :title="props.nativePanel?.projectName"><span v-if="props.nativePanel?.dirty" class="dirty-dot" aria-label="Unsaved changes" /><span class="project-name">{{ props.nativePanel?.projectName || 'No project open' }}</span></div>
    <button ref="commandTrigger" type="button" class="command-trigger" :aria-expanded="showCommands"
      aria-label="Search commands" title="Search commands (Ctrl+Q)" @click="showCommands ? closeCommands() : openCommands()">
      <WorkbenchIcon name="search" /><span>Search commands</span><kbd>Ctrl+Q</kbd>
    </button>
    <dialog v-if="showCommands" ref="commandDialog" class="command-palette overlay-modal overlay-surface overlay-controls" aria-label="Search commands"
      data-workspace-text-input @pointerdown.self="closeCommands()" @keydown.esc.stop.prevent="closeCommands()"
      @cancel.prevent="closeCommands()">
      <header class="overlay-header"><WorkbenchIcon name="search" /><strong>Search commands</strong><button type="button" aria-label="Close search" @click="closeCommands()"><WorkbenchIcon name="close" /></button></header>
      <div class="command-palette-content overlay-body">
        <input ref="commandInput" v-model="commandQuery" type="search" aria-label="Filter commands"
          placeholder="Type a command" @keydown.enter.prevent="runFirstCommand" />
        <p v-if="!visibleCommands.length">No matching commands</p>
        <ul v-else>
          <li v-for="item in visibleCommands" :key="item.id">
            <button type="button" :disabled="item.disabled" @click="runSearchCommand(item)">
              {{ item.label }} <kbd v-if="item.shortcut">{{ item.shortcut }}</kbd>
            </button>
          </li>
        </ul>

      </div>
    </dialog>
    <AccountMenu />
    <button type="button" class="header-icon-button" aria-label="Notifications" title="Notifications"
      :aria-expanded="ui.notificationsOpen" aria-controls="system-message-details"
      @click="ui.notificationsOpen = !ui.notificationsOpen"><WorkbenchIcon name="notification" /></button>
    <button type="button" id="toggle-project-explorer" class="header-icon-button" aria-label="Project Explorer"
      :aria-pressed="ui.explorerOpen" aria-controls="project-explorer" data-dock-trigger="explorer"
      title="Toggle Project Explorer" @click="ui.toggleExplorer()"><WorkbenchIcon name="explorer" /></button>
    <button type="button" class="header-icon-button" aria-label="Focus Mode"
      :aria-pressed="!!ui.focusRestore" :title="ui.focusRestore ? 'Exit Focus Mode' : 'Focus Mode'"
      @click="ui.toggleWorkspaceFocus()"><WorkbenchIcon name="reset" /></button>
    <button v-if="supportsFullscreen" type="button" class="header-icon-button fullscreen-toggle"
      :aria-label="isFullscreen ? 'Exit full screen' : 'Full screen'" :title="isFullscreen ? 'Exit full screen' : 'Full screen'"
      @click="toggleFullscreen"><WorkbenchIcon :name="isFullscreen ? 'restore-window' : 'full-window'" /></button>
    <button class="inspector-toggle" title="Open Inspector" aria-label="Open Inspector"
      aria-controls="property-manager" :aria-expanded="ui.propertiesOpen" data-dock-trigger="properties"
      @click="ui.openWindow('inspector')"><WorkbenchIcon name="inspector" /><span>Inspector</span></button>
  </header>
  <div class="ribbon-tabs" :class="{ 'is-collapsed': ui.componentToolbarCollapsed }" role="tablist" aria-label="Workbench ribbon" data-workspace-text-input>
    <button v-for="tab in ribbonTabs" :id="'workbench-tab-' + tab.id" :key="tab.id" type="button" role="tab"
      :aria-selected="ui.activeRibbonTab === tab.id" :aria-controls="'workbench-panel-' + tab.id"
      :tabindex="focusedTab === tab.id ? 0 : -1" @focus="focusedTab = tab.id"
      @click="selectTab(tab.id)" @keydown="tabKey">{{ tab.label }}</button>
  </div>
</template>
