import { StoreScopeMap } from '../../services/session/storeScope'
import { defineStore } from 'pinia'
import type { Project, VirtualCircuitSummary } from '@cirnet/contracts/dto'
import { projectsApi } from '../../services/api/projects'
import { errorMessage } from '../../services/api/client'
import { useNativeWorkbench } from '../../composables/workbench/useNativeWorkbench'
const pendingRequests=new StoreScopeMap<Set<AbortController>>()
function request(owner:object) {const controller=new AbortController();const values=pendingRequests.get(owner)??new Set<AbortController>();values.add(controller);pendingRequests.set(owner,values);return controller}
function release(owner:object,controller:AbortController){pendingRequests.get(owner)?.delete(controller)}
function abort(owner:object){for(const controller of pendingRequests.get(owner)??[])controller.abort();pendingRequests.delete(owner)}
export const useProjectStore=defineStore('projects',{
  state:()=>({projects:[] as Project[],selectedProjectId:null as string|null,circuits:[] as VirtualCircuitSummary[],
    projectsLoading:false,circuitsLoading:false,pending:false,error:null as string|null,navigationError:null as string|null,
    nextProjectCursor:null as string|null,nextCircuitCursor:null as string|null,principalId:null as string|null,
    generation:0,selectionVersion:0,saving:false}),
  getters:{
    selectedProject:state=>state.projects.find(project=>project.project_id===state.selectedProjectId)??null,
  },
  actions:{
    setPrincipal(id:string|null) {
      if(this.principalId===id)return
      this.principalId=id
      ++this.generation;++this.selectionVersion;abort(this)
      Object.assign(this,{projects:[],circuits:[],selectedProjectId:null,error:null,navigationError:null,
        projectsLoading:false,circuitsLoading:false,pending:false,nextProjectCursor:null,nextCircuitCursor:null,saving:false})
      useNativeWorkbench().selectSavedCircuit(undefined)
    },
    async loadProjects(append=false):Promise<boolean> {
      if(!this.principalId){this.error='Sign in or enable guest access to use server projects.';return false}
      if(this.projectsLoading)return false
      const version=this.generation,controller=request(this);this.projectsLoading=true;this.error=null
      try {
        const page=await projectsApi.list({limit:50,...(append?{cursor:this.nextProjectCursor}:{})},controller.signal)
        if(controller.signal.aborted||version!==this.generation)return false
        this.projects=append?[...new Map([...this.projects,...page.items].map(project=>[project.project_id,project])).values()]:page.items
        this.nextProjectCursor=page.next_cursor;return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.projectsLoading=false}
    },
    async selectProject(id:string):Promise<boolean> {
      const version=this.generation,selection=++this.selectionVersion,controller=request(this);this.error=null
      try {
        const project=await projectsApi.get(id,controller.signal)
        if(controller.signal.aborted||version!==this.generation||selection!==this.selectionVersion)return false
        this.projects=[...this.projects.filter(value=>value.project_id!==id),project];this.selectedProjectId=id;this.circuits=[];this.nextCircuitCursor=null
        return this.loadCircuits()
      }catch(error){if(!controller.signal.aborted&&version===this.generation&&selection===this.selectionVersion)this.error=errorMessage(error);return false}
      finally{release(this,controller)}
    },
    async loadCircuits(append=false):Promise<boolean> {
      const id=this.selectedProjectId;if(!id)return false
      const version=this.generation,selection=this.selectionVersion,controller=request(this);this.circuitsLoading=true
      try {
        const page=await projectsApi.circuits(id,{limit:50,...(append?{cursor:this.nextCircuitCursor}:{})},controller.signal)
        if(controller.signal.aborted||version!==this.generation||selection!==this.selectionVersion||this.selectedProjectId!==id)return false
        this.circuits=append?[...new Map([...this.circuits,...page.items].map(document=>[document.document_id,document])).values()]:page.items
        this.nextCircuitCursor=page.next_cursor;return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation&&selection===this.selectionVersion)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation&&selection===this.selectionVersion)this.circuitsLoading=false}
    },
    async createProject(name:string,description=''):Promise<boolean> {
      if(this.pending||!this.principalId)return false
      const version=this.generation,controller=request(this);this.pending=true;this.error=null
      try {
        const project=await projectsApi.create({name,description},controller.signal)
        if(controller.signal.aborted||version!==this.generation)return false
        this.projects=[...this.projects,project];this.selectedProjectId=project.project_id;this.circuits=[];this.nextCircuitCursor=null;return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.pending=false}
    },
    async renameProject(name:string,description:string):Promise<boolean> {
      const selected=this.selectedProject;if(!selected||this.pending)return false
      const version=this.generation,controller=request(this);this.pending=true;this.error=null
      try {
        const project=await projectsApi.update(selected.project_id,{base_revision:selected.revision,name,description},controller.signal)
        if(controller.signal.aborted||version!==this.generation)return false
        this.projects=this.projects.map(value=>value.project_id===project.project_id?project:value);return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.pending=false}
    },
    async deleteProject(confirmed:boolean):Promise<boolean> {
      const selected=this.selectedProject;if(!selected||this.pending||confirmed!==true)return false
      const version=this.generation,controller=request(this);this.pending=true;this.error=null
      const deletedDocuments = new Set(this.circuits.map(row => row.document_id))
      try {
        await projectsApi.remove(selected.project_id,selected.revision,controller.signal)
        if(controller.signal.aborted||version!==this.generation)return false
        this.projects=this.projects.filter(project=>project.project_id!==selected.project_id)
        const native=useNativeWorkbench()
        const saved = native.savedCircuit.value
        if (saved && deletedDocuments.has(saved.documentId)) native.selectSavedCircuit(undefined)
        if (this.selectedProjectId === selected.project_id) {
          this.selectionVersion++
          this.selectedProjectId = null
          this.circuits = []
          this.nextCircuitCursor = null
          this.circuitsLoading = false
        }
        return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.pending=false}
    },
    async deleteCircuit(document:VirtualCircuitSummary,confirmed:boolean):Promise<boolean> {
      if(this.pending||confirmed!==true)return false
      const version=this.generation,controller=request(this);this.pending=true;this.error=null
      try {
        await projectsApi.removeCircuit(document.document_id,document.revision,controller.signal)
        if(controller.signal.aborted||version!==this.generation)return false
        this.circuits=this.circuits.filter(value=>value.document_id!==document.document_id)
        const native=useNativeWorkbench()
        if(native.savedCircuit.value?.documentId===document.document_id)native.selectSavedCircuit(undefined)
        return true
      }catch(error){if(!controller.signal.aborted&&version===this.generation)this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.pending=false}
    },
    async openDocument(id:string):Promise<boolean> {
      const version=this.generation,selection=++this.selectionVersion,controller=request(this)
      this.error=null
      try {
        const document=await projectsApi.getCircuit(id,controller.signal)
        if(controller.signal.aborted||version!==this.generation||selection!==this.selectionVersion)return false
        if (document.project_id!==this.selectedProjectId) return false
        useNativeWorkbench().selectSavedCircuit({documentId:id,revision:document.revision,graph:document.graph})
        return true
      }catch(error){
        if(!controller.signal.aborted&&version===this.generation&&selection===this.selectionVersion)this.error=errorMessage(error)
        return false
      }finally{release(this,controller)}
    },
    async saveProjection(name:string, update:boolean):Promise<boolean> {
      const id=this.selectedProjectId, native=useNativeWorkbench(), base=native.savedCircuit.value
      if(!id||!name||!native.referenceAvailable.value||this.saving||(update&&!base))return false
      if(update&&!this.circuits.some(row=>row.document_id===base?.documentId))return false
      const version=this.generation,selection=this.selectionVersion,controller=request(this)
      const current=()=>!controller.signal.aborted&&version===this.generation&&selection===this.selectionVersion&&this.selectedProjectId===id
      this.saving=true;this.error=null
      try {
        const graph=await native.projectReference(controller.signal)
        if(!current())return false
        const read=update&&base
          ? await projectsApi.saveCircuit(base.documentId,{base_revision:base.revision,name,graph},controller.signal)
          : await projectsApi.createCircuit(id,{name,graph},controller.signal)
        if(!current())return false
        native.selectSavedCircuit({documentId:read.document_id,revision:read.revision,graph:read.graph})
        await this.loadCircuits()
        return true
      }catch(error){if(current())this.error=errorMessage(error);return false}
      finally{release(this,controller);if(version===this.generation)this.saving=false}
    },
    dispose(){abort(this)},
  },
})
