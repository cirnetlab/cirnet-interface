import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createApiClient} from '../../src/services/api/client'
import {createProjectsApi} from '../../src/services/api/projects'
import {callAvailableOperation} from '../../src/services/api/operations'
import {projection,remoteCircuit} from '../application/nativeProjectFixtures'

const graph=projection()
const document=remoteCircuit({document_id:'d',project_id:'p',name:'Design',graph})

test('circuit operations reject retired models before dispatch',async()=>{
  const client=createApiClient({fetcher:async()=>assert.fail('A retired graph must not leave the browser')})
  for(const schema_version of ['1.0','1.1','1.2']){
    await assert.rejects(callAvailableOperation(client,'validateVirtualCircuit',{body:{...graph,schema_version}}))
  }
})

test('Graph 1.3 mutations and validation select canonical operations without replay',async()=>{
  const paths:string[]=[]
  const client=createApiClient({baseUrl:'http://lab/api',fetcher:async(url,options)=>{paths.push(String(url));return Response.json(String(url).endsWith('/validate')?{valid:true,code:'OK',message:'Valid'}:document,{status:options?.method==='POST'&&String(url).endsWith('/circuits')?201:200})}})
  const projects=createProjectsApi(client)
  await projects.createCircuit('p',{name:'Design',graph})
  await projects.saveCircuit('d',{name:'Design',base_revision:1,graph})
  await callAvailableOperation(client,'validateVirtualCircuit',{body:graph})
  assert.deepEqual(paths,['http://lab/api/v3/projects/p/circuits','http://lab/api/v3/circuits/d','http://lab/api/v3/circuits/validate'])
})

test('a circuit read goes directly to the versioned endpoint',async()=>{
  const methods:string[]=[]
  const client=createApiClient({baseUrl:'http://lab/api',fetcher:async(url,options)=>{
    methods.push(`${options?.method} ${String(url)}`)
    return Response.json(document)
  }})
  assert.equal((await createProjectsApi(client).getCircuit('d')).graph.schema_version,'1.3')
  assert.deepEqual(methods,['GET http://lab/api/v3/circuits/d'])
})
