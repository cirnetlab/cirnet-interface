<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { editorTabs, type WorkspaceEditor } from '../../../config/workbenchChrome'
import type NativeProjectPanel from '../execution/NativeProjectPanel.vue'
import { useUiStore } from '../../../stores/workbench/ui'
import { useWorkspaceStore } from '../../../stores/workbench/workspace'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { editingTools, focusWorkbenchEditor, tabIndexForKey } from './workspaceCommands'

const props = defineProps<{ nativePanel?: InstanceType<typeof NativeProjectPanel> }>()
const ui = useUiStore()
const workspace = useWorkspaceStore()
const tools = computed(() => editingTools.filter(tool =>
  ui.activeEditor === '3d' || tool.id === 'select' || tool.id === 'wire'))
const emit = defineEmits<{ nativeProject: [] }>()
function activate(editor: WorkspaceEditor) {
  ui.selectEditor(editor)
  void nextTick(() => document.getElementById('native-workspace-heading')?.focus())
}
function viewKey(event: KeyboardEvent, editor: WorkspaceEditor) {
  const index = editorTabs.findIndex(tab => tab.id === editor)
  const next = tabIndexForKey(event, index, editorTabs.length)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    document.getElementById('native-workspace-heading')?.focus()
  } else if (next !== null) {
    event.preventDefault()
    const nextEditor = editorTabs[next].id
    ui.selectEditor(nextEditor)
    document.getElementById('workbench-view-tab-' + nextEditor)?.focus()
  }
}
</script>

<template>
  <div class="workspace-view-bar">
    <div class="workspace-view-tabs" role="tablist" aria-label="Workspace views">
      <button v-for="editor in editorTabs" :key="editor.id" type="button" :id="'workbench-view-tab-' + editor.id"
        role="tab" :aria-selected="ui.activeEditor === editor.id" :tabindex="ui.activeEditor === editor.id ? 0 : -1"
        aria-controls="native-workspace" @click="activate(editor.id)" @keydown="viewKey($event, editor.id)">
        <WorkbenchIcon :name="editor.icon" /> <span>{{ editor.label }}</span>
      </button>
    </div>
    <div class="workspace-editing-tools" role="group" aria-label="Native editing tools">
      <button v-for="tool in tools" :key="tool.id" type="button" :aria-label="tool.name" :title="tool.description"
        :disabled="!props.nativePanel?.documentId" :aria-pressed="workspace.tool === tool.id"
        @click="workspace.setTool(tool.id); focusWorkbenchEditor(ui.activeEditor)">
        <WorkbenchIcon :name="tool.id" />
      </button>
      <button v-if="ui.activeEditor === '3d'" type="button" :disabled="!props.nativePanel?.viewport?.hasContent" aria-label="Fit assembly" @click="props.nativePanel?.viewport?.fit()">
        <WorkbenchIcon name="reset" />
      </button>
    </div>
    <button type="button" @click="emit('nativeProject')">
      <WorkbenchIcon name="open" /> Native project
    </button>
  </div>
</template>
