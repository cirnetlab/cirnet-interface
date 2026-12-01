<script setup lang="ts">
import { nextTick } from 'vue'
import type NativeProjectPanel from '../execution/NativeProjectPanel.vue'
import { useUiStore } from '../../../stores/workbench/ui'
import WorkbenchIcon from './WorkbenchIcon.vue'
import DockResizeHandle from './DockResizeHandle.vue'
const props = defineProps<{ nativePanel?: InstanceType<typeof NativeProjectPanel> }>()
const ui = useUiStore()

function closeExplorer() {
  ui.explorerVisible = false
  void nextTick(() => document.getElementById('toggle-project-explorer')?.focus())
}
function escapeExplorer(event: KeyboardEvent) {
  if (ui.pinnedDocks.explorer || ui.activeRibbonGroup) return
  event.preventDefault()
  event.stopPropagation()
  closeExplorer()
}
</script>

<template>
  <aside v-show="ui.explorerOpen" id="project-explorer"
    class="project-explorer" aria-labelledby="project-explorer-title" data-workspace-text-input
    @keydown.esc="escapeExplorer">
    <header class="dock-heading"><WorkbenchIcon name="explorer" />
      <h2 id="project-explorer-title">Project Explorer</h2>
      <button type="button" :aria-label="ui.pinnedDocks.explorer ? 'Unpin Project Explorer' : 'Pin Project Explorer'"
        :title="ui.pinnedDocks.explorer ? 'Unpin Project Explorer' : 'Pin Project Explorer'"
        :aria-pressed="ui.pinnedDocks.explorer" @click="ui.toggleDockPin('explorer')">
        <WorkbenchIcon :name="ui.pinnedDocks.explorer ? 'pin' : 'unpin'" />
      </button>
      <button type="button" aria-label="Close Project Explorer" title="Close Project Explorer"
        @click="closeExplorer"><WorkbenchIcon name="close" /></button>
    </header>
    <div class="explorer-content">
      <details open>
        <summary>{{ props.nativePanel?.projectName || 'No native project' }}</summary>
        <ul class="explorer-components">
          <li v-for="entry in props.nativePanel?.documents" :key="entry.id">
            <button type="button" :aria-pressed="props.nativePanel?.documentId === entry.id"
              :disabled="props.nativePanel?.dirty || props.nativePanel?.busy" @click="props.nativePanel?.chooseDocument(entry.id)">
              <WorkbenchIcon :name="entry.kind === 'assembly' ? 'view-3d' : entry.kind === 'schematic' ? 'schematic' : 'library'" />
              <span>{{ entry.title || entry.id }}</span>
            </button>
          </li>
        </ul>
        <button v-if="!props.nativePanel?.projectName" type="button" @click="props.nativePanel?.openFile()">Open native project</button>
        <details>
          <summary>Results</summary>
          <ul class="explorer-components">
            <li><button type="button" @click="ui.openWindow('history')">Experiment history</button></li>
          </ul>
        </details>
      </details>
      <button type="button" class="explorer-projects" @click="ui.openWindow('projects')">
        <WorkbenchIcon name="open" /> Browse projects
      </button>
    </div>
    <DockResizeHandle dock="explorer" label="Resize Project Explorer" controls="project-explorer" />
  </aside>
</template>
