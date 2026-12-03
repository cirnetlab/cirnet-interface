<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useLabConnection } from '../../composables/lab/useLabConnection'
import { useLabNavigation } from '../../composables/workbench/useLabNavigation'
import { useProjectWorkspace } from '../../composables/workbench/useProjectWorkspace'
import { useNativeWorkbench } from '../../composables/workbench/useNativeWorkbench'
import { useUiStore } from '../../stores/workbench/ui'
import { observeElementSize } from '../../composables/workbench/frameTasks'
import AppTitleBar from './chrome/AppTitleBar.vue'
import WorkbenchRibbon from './WorkbenchRibbon.vue'
import { provideExecutionCommands } from '../../composables/lab/useExecutionCommands'
import { useWorkspaceMessages } from '../../composables/workbench/useWorkspaceMessages'
import ToolRail from './chrome/ToolRail.vue'
import SimulationStatusBar from './execution/SimulationStatusBar.vue'
import FloatingWindowManager from '../windows/FloatingWindowManager.vue'
import ProjectExplorer from './chrome/ProjectExplorer.vue'
import WorkspaceViewBar from './chrome/WorkspaceViewBar.vue'
import NativeProjectPanel from './execution/NativeProjectPanel.vue'
import { useAuthStore } from '../../stores/auth'
const ui = useUiStore(), layout = ref<HTMLElement>()
const auth = useAuthStore()
const native = useNativeWorkbench()
const titleBar = ref<InstanceType<typeof AppTitleBar>>()
const nativePanel = ref<InstanceType<typeof NativeProjectPanel>>()
const principal = computed(() => auth.principal?.principal_id ?? null)
watch(principal, () => native.selectSavedCircuit(undefined), { flush: 'sync' })
function dismissWorkspaceOverlays(event: PointerEvent) {
  if (!(event.target instanceof Element)) return
  if (ui.notificationsOpen && !event.target.closest('#system-message-details, [aria-controls="system-message-details"]')) {
    ui.notificationsOpen = false
  }
  if (ui.explorerOpen && !ui.pinnedDocks.explorer && !event.target.closest('#project-explorer, [data-dock-trigger="explorer"]')) {
    ui.explorerVisible = false
  }
  if (ui.propertiesOpen && !ui.pinnedDocks.properties && !event.target.closest('#property-manager, [data-dock-trigger="properties"]')) {
    ui.closeWindow('inspector')
  }
}
let layoutObserver: ReturnType<typeof observeElementSize> | undefined
onMounted(() => {
  if (layout.value) layoutObserver = observeElementSize(layout.value, ui.setWorkbenchSize)
})
onUnmounted(() => layoutObserver?.disconnect())
provideExecutionCommands()
useWorkspaceMessages()
useLabConnection()
useProjectWorkspace()
useLabNavigation()
</script>
<template>
  <div class="single-workspace-shell" :class="{
    'explorer-open': ui.explorerOpen && ui.pinnedDocks.explorer,
    'properties-open': ui.propertiesOpen && ui.pinnedDocks.properties,
    'explorer-overlay': ui.explorerOpen && !ui.pinnedDocks.explorer,
    'properties-overlay': ui.propertiesOpen && !ui.pinnedDocks.properties,
  }" @pointerdown.capture="dismissWorkspaceOverlays">
    <a class="skip-link" href="#workspace">Skip to workspace</a>
    <AppTitleBar ref="titleBar" :native-panel="nativePanel" />
    <div ref="layout" class="workbench-layout" :style="{
      '--drawer-top': ui.drawerInsets.top + 'px',
      '--drawer-left': ui.drawerInsets.left + 'px',
      '--ribbon-popup-space': Math.max(0, ui.workbenchSize.height - ui.drawerInsets.top) + 'px',
      '--cedl-left': ui.dockLayout('explorer').width + 'px',
      '--cedl-right': ui.dockLayout('properties').width + 'px',
    }">
      <WorkbenchRibbon :file-items="titleBar?.fileItems ?? []" :native-panel="nativePanel" @file-command="titleBar?.fileCommand($event)"
        @component="nativePanel?.chooseCatalogPart($event)" />
      <div class="workbench-body">
        <ToolRail :assembly-active="nativePanel?.visibleEditor === '3d'" :assembly-available="nativePanel?.canShowAssembly"
          @edit="nativePanel?.showView('assembly', true)" />
        <main id="workspace" class="workspace-stage" tabindex="-1" aria-label="Circuit workbench">
          <WorkspaceViewBar :native-panel="nativePanel" @native-project="nativePanel?.openFile()" />
          <section id="native-workspace" class="native-workspace" aria-labelledby="native-workspace-heading" data-workspace-text-input>
            <header>
              <h2 id="native-workspace-heading" tabindex="-1">Native project</h2>
              <button type="button" @click="ui.openWindow('assignments')">Assignments</button>
              <button type="button" @click="ui.openWindow('projects')">Remote projects</button>
            </header>
            <NativeProjectPanel :key="principal ?? 'signed-out'" ref="nativePanel" main :locked="!auth.ready" />
          </section>
          <ProjectExplorer :native-panel="nativePanel" />
          <FloatingWindowManager />
        </main>
      </div>
    </div>
    <SimulationStatusBar :editor="nativePanel?.visibleEditor" :viewport="nativePanel?.viewport" />
  </div>
</template>

<style scoped>
.native-workspace {
  position: absolute;
  inset: var(--editor-top) var(--editor-right) var(--cedl-gap) var(--editor-left);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: var(--cedl-gap);
  min-inline-size: 0;
  background: var(--cedl-chrome);
}
.native-workspace header { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-inline: 4px; }
.native-workspace header h2 { margin: 0 auto 0 0; font-size: 1rem; }
.native-workspace header button {
  color: var(--cedl-blue);
  background: var(--cedl-panel);
  border-color: var(--cedl-line);
}
.native-workspace header button:hover { background: var(--cedl-hover); }
</style>
