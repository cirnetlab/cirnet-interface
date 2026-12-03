<script setup lang="ts">
import { computed, nextTick } from 'vue'
import type { WorkbenchViewport } from '../../../config/workbenchViewport'
import type { WorkspaceEditor } from '../../../config/workbenchChrome'
import { useWorkspaceStore } from '../../../stores/workbench/workspace'
import WorkbenchIcon from '../chrome/WorkbenchIcon.vue'
import SystemMessage from '../SystemMessage.vue'
import WindowSwitcher from '../../windows/WindowSwitcher.vue'
const props=defineProps<{ editor?: WorkspaceEditor | null; viewport?: WorkbenchViewport }>()
const workspace=useWorkspaceStore()
// Absorb numerical pose noise at the real camera limits.
const zoomOutDisabled=computed(()=>workspace.zoom<=workspace.minZoom+Math.max(1,workspace.minZoom)*1e-10)
const zoomInDisabled=computed(()=>workspace.zoom>=workspace.maxZoom-Math.max(1,workspace.maxZoom)*1e-10)
function zoomToArea() {
  workspace.toggleZoomArea()
  if (workspace.zoomAreaActive) void nextTick(() => props.viewport?.focus())
}
function marqueeSelect() {
  workspace.toggleMarquee()
  if (workspace.marqueeActive) void nextTick(() => props.viewport?.focus())
}
</script>
<template>
  <footer class="simulation-statusbar" aria-label="Workspace status">
    <SystemMessage />
    <div v-if="props.viewport" class="status-viewport-tools" role="toolbar" aria-label="Workspace view controls">
      <label class="snap-toggle" title="Workspace Object Snap: align placement and movement to 0.5-unit spacing, dock modular breadboards and snap gizmo rotation to 15 degrees."><input v-model="workspace.snap" type="checkbox" aria-label="Workspace Object Snap" aria-describedby="workspace-snap-help" />Object Snap</label>
      <button aria-label="Zoom Out" title="Zoom Out" :disabled="!props.viewport || zoomOutDisabled" @click="props.viewport?.zoomOut()"><WorkbenchIcon name="minus" /></button>
      <output aria-label="Workspace magnification">{{ Math.round(workspace.zoom * 100) / 100 }}%</output>
      <button aria-label="Zoom In" title="Zoom In" :disabled="!props.viewport || zoomInDisabled" @click="props.viewport?.zoomIn()"><WorkbenchIcon name="plus" /></button>
      <button aria-label="Marquee Select" title="Marquee Select" :disabled="!props.viewport" :aria-pressed="workspace.marqueeActive" @click="marqueeSelect"><WorkbenchIcon name="marquee-select" /></button>
      <button aria-label="Zoom To View Entire Circuit" title="Zoom To View Entire Circuit" :disabled="!props.viewport?.hasContent" @click="props.viewport?.fit()"><WorkbenchIcon name="reset" /></button>
      <button aria-label="Zoom To Area" title="Zoom To Area" :disabled="!props.viewport" :aria-pressed="workspace.zoomAreaActive" @click="zoomToArea"><WorkbenchIcon name="zoom-area" /></button>
    </div>
    <div v-else-if="props.editor === 'schematic'" class="status-schematic">Schematic</div>
    <WindowSwitcher />
    <span v-if="props.viewport" id="workspace-snap-help" class="visually-hidden">Workspace Object Snap aligns placement and movement to 0.5-unit spacing, docks modular breadboards during free movement and snaps gizmo rotation to 15 degrees. Turn off for fine positioning and continuous rotation.</span>
  </footer>
</template>
