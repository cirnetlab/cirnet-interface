import type { ApiOperations } from '@cirnet/contracts/operations'
import { apiClient,type ApiClient } from './client'
import { callAvailableOperation, callOperation } from './operations'
import type { CircuitGraphV13, VirtualCircuitDocument, VirtualCircuitPage } from '@cirnet/contracts/dto'
export function createProjectsApi(client:ApiClient) {
  return {
    list(query:ApiOperations['listProjects']['query']={},signal?:AbortSignal){return callOperation(client,'listProjects',{query,signal})},
    create(body:ApiOperations['createProject']['request'],signal?:AbortSignal){return callOperation(client,'createProject',{body,signal})},
    get(project_id:string,signal?:AbortSignal){return callOperation(client,'getProject',{path:{project_id},signal})},
    update(project_id:string,body:ApiOperations['updateProject']['request'],signal?:AbortSignal){return callOperation(client,'updateProject',{path:{project_id},body,signal})},
    remove(project_id:string,base_revision:number,signal?:AbortSignal){return callOperation(client,'deleteProject',{path:{project_id},body:{base_revision},signal})},
    async circuits(project_id:string,query:{limit?:number;cursor?:string|null}={},signal?:AbortSignal) {
      return await callAvailableOperation(client,'listVirtualCircuits',{path:{project_id},query,signal}) as VirtualCircuitPage
    },
    async getCircuit(document_id:string,signal?:AbortSignal) {
      return await callAvailableOperation(client,'getVirtualCircuit',{path:{document_id},signal}) as VirtualCircuitDocument
    },
    async createCircuit(project_id:string,body:{name:string;graph:CircuitGraphV13},signal?:AbortSignal){
      return await callAvailableOperation(client,'createVirtualCircuit',{path:{project_id},body,signal}) as VirtualCircuitDocument
    },
    async saveCircuit(document_id:string,body:{base_revision:number;name:string;graph:CircuitGraphV13},signal?:AbortSignal){
      return await callAvailableOperation(client,'saveVirtualCircuit',{path:{document_id},body,signal}) as VirtualCircuitDocument
    },
    removeCircuit(document_id:string,base_revision:number,signal?:AbortSignal){return callOperation(client,'deleteCircuit',{path:{document_id},body:{base_revision},signal})},
  }
}
export const projectsApi=createProjectsApi(apiClient)
