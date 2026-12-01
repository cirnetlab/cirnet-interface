<script setup lang="ts">
import { ref,watch } from 'vue'
import { useProjectStore } from '../../stores/documents/projects'
import { useNativeWorkbench } from '../../composables/workbench/useNativeWorkbench'
import type { VirtualCircuitSummary } from '@cirnet/contracts/dto'
const projects=useProjectStore(),native=useNativeWorkbench()
const newName=ref(''),newDescription=ref(''),projectName=ref(''),projectDescription=ref('')
const circuitName=ref('')
type Confirmation={kind:'project';id:string}|{kind:'circuit';document:VirtualCircuitSummary}
const confirmation=ref<Confirmation|null>(null)
watch(()=>projects.selectedProject,project=>{projectName.value=project?.name??'';projectDescription.value=project?.description??''},{immediate:true})
watch(()=>projects.principalId,()=>{confirmation.value=null;newName.value='';newDescription.value='';void projects.loadProjects()},{immediate:true})
async function create(){if(await projects.createProject(newName.value.trim(),newDescription.value)){newName.value='';newDescription.value=''}}
async function confirm(){
  const intent=confirmation.value;confirmation.value=null
  if(intent?.kind==='project'&&projects.selectedProjectId===intent.id)await projects.deleteProject(true)
  else if(intent?.kind==='circuit')await projects.deleteCircuit(intent.document,true)
}
</script>
<template>
  <section class="project-manager lab-window overlay-controls" aria-label="Project Manager">
    <p>Save a projection of the committed native schematic as a private Remote circuit revision.</p>
    <p class="save-status" role="status" aria-label="Server save status">
      <template v-if="projects.saving">Saving projection…</template>
      <template v-else-if="native.savedCircuit.value">Selected revision {{ native.savedCircuit.value.revision }}</template>
      <template v-else>No saved revision selected</template>
    </p>
    <p v-if="projects.error || projects.navigationError" role="alert">{{ projects.error || projects.navigationError }}</p>
    <div v-if="confirmation" class="confirmation" role="group" aria-label="Confirm project action">
      <p>{{ confirmation.kind==='project'?'Delete this Remote project and all its saved revisions?':'Delete this Remote circuit?' }}</p>
      <button aria-label="Confirm project action" @click="confirm">Confirm</button><button @click="confirmation=null">Cancel</button>
    </div>
    <div class="project-columns">
      <section aria-label="Server projects">
        <h3>Projects</h3><button aria-label="Refresh projects" :disabled="projects.projectsLoading" @click="projects.loadProjects()">Refresh</button>
        <p v-if="projects.projectsLoading">Loading projects…</p>
        <ul><li v-for="project in projects.projects" :key="project.project_id"><button :aria-label="`Open project ${project.name}`" :aria-pressed="projects.selectedProjectId===project.project_id" @click="projects.selectProject(project.project_id)">{{ project.name }}</button></li></ul>
        <button v-if="projects.nextProjectCursor" :disabled="projects.projectsLoading" @click="projects.loadProjects(true)">More projects</button>
        <label>New project name<input aria-label="New project name" maxlength="128" :value="newName" @input="newName=($event.target as HTMLInputElement).value" /></label>
        <label>Description<textarea aria-label="New project description" maxlength="2000" :value="newDescription" @input="newDescription=($event.target as HTMLTextAreaElement).value" /></label>
        <button aria-label="Create project" :disabled="projects.pending || !newName.trim() || !projects.principalId" @click="create">Create project</button>
      </section>
      <section aria-label="Server circuits">
        <h3>{{ projects.selectedProject?.name || 'Select a project' }}</h3>
        <template v-if="projects.selectedProject">
          <label>Project name<input aria-label="Project name" :value="projectName" maxlength="128" @input="projectName=($event.target as HTMLInputElement).value" /></label>
          <label>Project description<textarea aria-label="Project description" :value="projectDescription" maxlength="2000" @input="projectDescription=($event.target as HTMLTextAreaElement).value" /></label>
          <div class="actions"><button :disabled="projects.pending || !projectName.trim()" aria-label="Update project" @click="projects.renameProject(projectName.trim(),projectDescription)">Update project</button><button :disabled="projects.pending" aria-label="Delete project" @click="confirmation={kind:'project',id:projects.selectedProjectId!}">Delete project</button></div>
        </template>
        <p v-if="projects.circuitsLoading">Loading circuits…</p>
        <ul><li v-for="document in projects.circuits" :key="document.document_id" class="document-row"><button :aria-label="`Select saved circuit ${document.name}`" @click="projects.openDocument(document.document_id)">{{ document.name }} · r{{ document.revision }}</button><button :aria-label="`Delete circuit ${document.name}`" :disabled="projects.pending" @click="confirmation={kind:'circuit',document}">Delete</button></li></ul>
        <button v-if="projects.nextCircuitCursor" :disabled="projects.circuitsLoading" @click="projects.loadCircuits(true)">More circuits</button>
        <label>Projection name <input v-model="circuitName" maxlength="128" /></label>
        <div class="actions">
          <button :disabled="projects.saving || !native.referenceAvailable.value || !projects.selectedProjectId || !circuitName.trim()"
            @click="projects.saveProjection(circuitName.trim(), false)">Save as new Remote circuit</button>
          <button :disabled="projects.saving || !native.referenceAvailable.value || !native.savedCircuit.value || !circuitName.trim() ||
            !projects.circuits.some(document => document.document_id === native.savedCircuit.value?.documentId)"
            @click="projects.saveProjection(circuitName.trim(), true)">Update selected Remote revision</button>
        </div>
      </section>
    </div>
  </section>
</template>
<style scoped>
.project-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: var(--overlay-space); }
.project-manager ul { list-style: none; padding: 0; margin: var(--cedl-gap) 0; }
.document-row { display: flex; gap: var(--cedl-gap); flex-wrap: wrap; }
.document-row > button:first-child { flex: 1; text-align: start; }
</style>
