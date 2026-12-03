<script setup lang="ts">
import { computed } from 'vue'
import { editorTabs, type WorkspaceEditor } from '../../../config/workbenchChrome'
import type NativeProjectPanel from '../execution/NativeProjectPanel.vue'
import { useWorkspaceStore } from '../../../stores/workbench/workspace'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { editingTools, focusWorkbenchEditor, tabIndexForKey } from './workspaceCommands'

const props = defineProps<{ nativePanel?: InstanceType<typeof NativeProjectPanel> }>()
const workspace = useWorkspaceStore()
const selectedEditor = computed(() => props.nativePanel?.visibleEditor)
const availableTabs = computed(() => editorTabs.filter(tab =>
  tab.id === '3d' ? props.nativePanel?.canShowAssembly : props.nativePanel?.canShowSchematic))
const tabStop = computed(() => selectedEditor.value ?? availableTabs.value[0]?.id)
const tools = computed(() => selectedEditor.value === '3d' ? editingTools :
  selectedEditor.value === 'schematic' ? editingTools.filter(tool => tool.id === 'select' || tool.id === 'wire') : [])
const activeTool = computed(() => selectedEditor.value === 'schematic' && workspace.tool !== 'wire' ? 'select' : workspace.tool)
const toolsDisabled = computed(() => props.nativePanel?.editingDisabled ||
  (selectedEditor.value === '3d' && !props.nativePanel?.viewport))
const emit = defineEmits<{ nativeProject: [] }>()
function activate(editor: WorkspaceEditor, focus = true) {
  props.nativePanel?.showView(editor === '3d' ? 'assembly' : 'schematic', focus)
}
function viewKey(event: KeyboardEvent, editor: WorkspaceEditor) {
  const tabs = availableTabs.value
  const index = tabs.findIndex(tab => tab.id === editor)
  if (index < 0) return
  const next = tabIndexForKey(event, index, tabs.length)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    document.getElementById('native-workspace-heading')?.focus()
  } else if (next !== null) {
    event.preventDefault()
    const nextEditor = tabs[next].id
    activate(nextEditor, false)
    document.getElementById('workbench-view-tab-' + nextEditor)?.focus()
  }
}
function edit(tool: (typeof editingTools)[number]['id']) {
  if (!selectedEditor.value || toolsDisabled.value) return
  workspace.setTool(tool)
  focusWorkbenchEditor(selectedEditor.value)
}
</script>

<template>
  <div class="workspace-view-bar">
    <div class="workspace-view-heading">
      <div class="workspace-view-tabs" role="tablist" aria-label="Workspace views">
        <button v-for="editor in editorTabs" :key="editor.id" type="button" :id="'workbench-view-tab-' + editor.id"
          role="tab" :aria-selected="selectedEditor === editor.id" :tabindex="tabStop === editor.id ? 0 : -1"
          :disabled="!availableTabs.includes(editor)"
          aria-controls="native-workspace" @click="activate(editor.id)" @keydown="viewKey($event, editor.id)">
          <WorkbenchIcon :name="editor.icon" /> <span>{{ editor.label }}</span>
        </button>
      </div>
      <button type="button" class="workspace-project-command" aria-label="Native project"
        :disabled="!props.nativePanel || props.nativePanel.locked" @click="emit('nativeProject')">
        <WorkbenchIcon name="open" /> <span>Native project</span>
      </button>
    </div>
    <div class="workspace-editing-tools" role="group" aria-label="Native editing tools">
      <button v-for="tool in tools" :key="tool.id" type="button" :aria-label="tool.name" :title="tool.description"
        :disabled="toolsDisabled" :aria-pressed="activeTool === tool.id" @click="edit(tool.id)">
        <WorkbenchIcon :name="tool.id" />
      </button>
      <button v-if="selectedEditor === '3d'" type="button" :disabled="!props.nativePanel?.viewport?.hasContent" aria-label="Fit assembly" @click="props.nativePanel?.viewport?.fit()">
        <WorkbenchIcon name="reset" />
      </button>
    </div>
  </div>
</template>
