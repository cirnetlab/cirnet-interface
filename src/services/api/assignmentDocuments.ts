import type {AssignmentAuthoringSaveV3,AssignmentAuthoringPublicationV3} from '@cirnet/contracts/dto'
import type {AssignmentDefinition} from '../../types/assignment'
import {apiClient} from './client'
import {callOperation} from './operations'
export const assignmentDocumentsApi={
 list(query:{limit?:number;cursor?:string|null}={},signal?:AbortSignal){return callOperation(apiClient,'listAssignmentDocumentsV3',{query,signal})},
 get(id:string,signal?:AbortSignal){return callOperation(apiClient,'getAssignmentDocumentV3',{path:{assignment_id:id},signal})},
 create(definition:AssignmentDefinition,signal?:AbortSignal){return callOperation(apiClient,'createAssignmentDocumentV3',{body:{definition},signal})},
 save(id:string,body:AssignmentAuthoringSaveV3,signal?:AbortSignal){return callOperation(apiClient,'saveAssignmentDocumentV3',{path:{assignment_id:id},body,signal})},
 publish(id:string,body:AssignmentAuthoringPublicationV3,signal?:AbortSignal){return callOperation(apiClient,'publishAssignmentDocumentV3',{path:{assignment_id:id},body,signal})},
}
