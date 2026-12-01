import { onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '../../stores/auth'
import { useProjectStore } from '../../stores/documents/projects'
import { useUiStore } from '../../stores/workbench/ui'

export function useProjectWorkspace() {
  const auth = useAuthStore(), projects = useProjectStore(), ui = useUiStore(), route = useRoute()
  const scope = watch(() => auth.principal?.principal_id ?? null, id => projects.setPrincipal(id), { immediate: true, flush: 'sync' })
  let generation = 0
  const navigate = watch(() => [route.fullPath, auth.ready, auth.principal?.principal_id] as const, async () => {
    const version = ++generation
    if (!auth.ready) return
    projects.navigationError = null
    if (route.name === 'UnknownWorkspace') {
      projects.navigationError = 'This workspace address does not exist.'
      ui.openWindow('projects')
      return
    }
    if (route.name !== 'ProjectWorkspace' && route.name !== 'ProjectCircuit') return
    const projectId = String(route.params.projectId)
    const documentId = typeof route.params.documentId === 'string' ? route.params.documentId : undefined
    ui.openWindow('projects')
    if (!await projects.selectProject(projectId) || version !== generation || !documentId) return
    if (!await projects.openDocument(documentId) && version === generation) {
      projects.navigationError = 'Circuit not found in this project, or access is unavailable.'
    }
  }, { immediate: true })
  onUnmounted(() => { ++generation; scope(); navigate(); projects.dispose() })
}
