import { fileCommand, expectEventConnection, selectRun } from '../helpers/workbench-ui'
import {test,expect,type Browser,type BrowserContext,type Page} from '@playwright/test'
import {createHash,randomUUID} from 'node:crypto'
import type {ExperimentRecord} from '@cirnet/contracts/dto'
import {readFile} from 'node:fs/promises'
import {parseStructural} from '../../src/contracts/structural'
import {decodeDigitalCapture} from '../../src/services/captures/digital'
const origin=process.env.CIRNET_E2E_API_TARGET ?? 'http://127.0.0.1:14173'
const experimentCreatePath='/api/v3/experiments'
const nativeProjection=process.env.CIRNET_E2E_NATIVE_PROJECTION_FILE
const assignmentPanel=(page:Page)=>page.getByRole('region',{name:'Assignments',exact:true})
const historyPanel=(page:Page)=>page.getByRole('region',{name:'Experiment history and queue',exact:true})
const graph=(name='AND working circuit')=>({schema_version:'1.0',circuit_id:'w6-and-circuit',modules:[{id:'X',type:'DIGITAL_SWITCH',properties:{state:false}},{id:'Y',type:'DIGITAL_SWITCH',properties:{state:true}},{id:'G',type:'74HC08'},{id:'L',type:'LED'},{id:'BB',type:'BREADBOARD'}],connections:[{source:'X.OUT',destination:'G.A1'},{source:'Y.OUT',destination:'G.B1'},{source:'G.Y1',destination:'L.IN'}],metadata:{name,opaque_extension:{retain:['exact',7]}}})
async function admin(browser:Browser){const context=await browser.newContext({baseURL:origin}),session=parseStructural('SessionView',await(await context.request.get('/api/auth/session')).json());const response=await context.request.post('/api/auth/login',{headers:{Origin:origin,'X-CIRNET-CSRF':session.csrf_token},data:{username:'e2e_admin',password:process.env.CIRNET_E2E_ADMIN_PASSWORD!}});expect(response.status()).toBe(200);return {context,session:parseStructural('SessionView',await response.json())}}
async function createUser(context:BrowserContext,csrf:string,role:'INSTRUCTOR'|'STUDENT'){const username=`w6_${role.toLowerCase()}_${randomUUID().slice(0,8)}`,password=`secret-${randomUUID()}`;expect((await context.request.post('/api/admin/users',{headers:{Origin:origin,'X-CIRNET-CSRF':csrf},data:{username,password,display_name:username,role}})).status()).toBe(201);return {username,password}}
async function login(page:Page,user:{username:string;password:string}){await page.goto('/');await page.getByRole('button',{name:'Open account',exact:true}).click();await page.getByLabel('Username',{exact:true}).fill(user.username);await page.getByLabel('Password',{exact:true}).fill(user.password);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();await page.getByRole('button',{name:'Close account',exact:true}).click();await expectEventConnection(page)}
async function openAssignments(page:Page){await fileCommand(page, 'Assignment');await expect(assignmentPanel(page)).toBeVisible()}
async function importGraph(page:Page,value=graph()){await page.getByLabel('Open circuit file',{exact:true}).setInputFiles({name:'and.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});await expect(page.locator('.project-title')).toContainText(String(value.metadata.name))}
async function title(page:Page,value:string){
 const input=assignmentPanel(page).getByLabel('Assignment title',{exact:true})
 await input.fill(value);await input.press('Tab');await expect(input).toHaveValue(value)
 await expect.poll(async()=>JSON.parse(await assignmentPanel(page).getByLabel('Assignment definition JSON',{exact:true}).inputValue()).title).toBe(value)
}
async function save(page:Page,revision:number){await assignmentPanel(page).getByRole('button',{name:'Save assignment draft',exact:true}).click();await expect(assignmentPanel(page).getByLabel('Assignment save status',{exact:true})).toContainText(`revision ${revision}`);await expect(assignmentPanel(page).getByLabel('Assignment save status',{exact:true})).toContainText('saved')}
async function endpoint(page:Page,id:string,role:string,target:string){const panel=assignmentPanel(page);await panel.getByLabel('Endpoint ID',{exact:true}).fill(id);await panel.getByLabel('Endpoint role',{exact:true}).selectOption(role);await panel.getByLabel('Endpoint target',{exact:true}).fill(target);await panel.getByRole('button',{name:'Add assignment endpoint',exact:true}).click()}
async function history(page:Page){await fileCommand(page, 'History');await expect(historyPanel(page)).toBeVisible()}

const virtualDialog = (page: Page) => page.getByRole('dialog', { name: 'Virtual Digital', exact: true })
const runSavedCircuit = (page: Page) => virtualDialog(page).getByRole('button', { name: 'Run saved circuit', exact: true })

async function saveNativeCircuit(page: Page, projection: string) {
  await fileCommand(page, 'Open Project')
  const projects = page.getByRole('region', { name: 'Project Manager', exact: true })
  await projects.getByLabel('New project name', { exact: true }).fill('Canonical AND ' + randomUUID())
  await projects.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(projects.getByRole('button', { name: 'Update project', exact: true })).toBeEnabled()
  await (await selectRun(page)).getByRole('button', { name: 'Virtual Digital', exact: true }).click()
  const dialog = virtualDialog(page)
  await dialog.getByLabel('Projection file').setInputFiles(projection)
  await dialog.getByLabel('Circuit name').fill('Canonical AND')
  const saving = page.waitForResponse(response => response.request().method() === 'POST' &&
    new URL(response.url()).pathname.startsWith('/api/v3/projects/') && response.status() === 201)
  await dialog.getByRole('button', { name: 'Validate and save projection', exact: true }).click()
  const document = await (await saving).json()
  expect(document.graph.schema_version).toBe('1.3')
  expect(document.graph.provenance.kind).toBe('native')
  await expect(dialog.getByLabel('Saved circuit revision')).toHaveValue(document.document_id)
  await expect(runSavedCircuit(page)).toBeEnabled()
  return { id: document.document_id as string, revision: document.revision as number }
}

function expectSavedRevision(body: unknown, circuit: { id: string; revision: number }) {
  expect(body).toMatchObject({ circuit_document_id: circuit.id, circuit_revision: circuit.revision })
  expect(body).not.toHaveProperty('circuit_graph')
}

test('instructor drafts publish stable student views and CAS conflicts preserve local answers for a fork',async({browser})=>{
 test.setTimeout(120_000)
 const setup=await admin(browser),teacher=await createUser(setup.context,setup.session.csrf_token,'INSTRUCTOR'),student=await createUser(setup.context,setup.session.csrf_token,'STUDENT')
 const teacherContext=await browser.newContext({baseURL:origin}),studentContext=await browser.newContext({baseURL:origin}),page=await teacherContext.newPage(),learner=await studentContext.newPage()
 try{
  await login(page,teacher);await importGraph(page);const canvas=page.getByLabel('Three-dimensional circuit workspace',{exact:true});await canvas.evaluate(element=>element.setAttribute('data-w6-canvas','preserved'))
  await openAssignments(page);await assignmentPanel(page).getByRole('button',{name:'New assignment draft',exact:true}).click();await title(page,'Published AND lesson')
  const id=await assignmentPanel(page).getByLabel('Assignment ID',{exact:true}).inputValue()
  await endpoint(page,'x','INPUT_SOURCE','X.OUT');await endpoint(page,'y','OUTPUT_SENSE','L.IN')
  await assignmentPanel(page).getByLabel('Expected signal name',{exact:true}).fill('y');await assignmentPanel(page).getByLabel('Expected signal time',{exact:true}).fill('10');await assignmentPanel(page).getByRole('button',{name:'Add expected signal',exact:true}).click()
  await assignmentPanel(page).getByRole('button',{name:'Use current circuit as reference',exact:true}).click();await save(page,1)
  await assignmentPanel(page).getByRole('button',{name:'Publish saved assignment',exact:true}).click();await expect(assignmentPanel(page).getByLabel('Assignment save status',{exact:true})).toContainText('published revision 2')
  const privateDocument=parseStructural('AssignmentAuthoringDocumentV2',await(await teacherContext.request.get(`/api/v2/assignment-documents/${id}`)).json());expect(privateDocument.definition.reference_design_graph).toEqual(graph());expect(privateDocument.definition.expected_behavior?.expected_signals).toEqual([{signal:'y',time_ns:10,value:0}])
  await login(learner,student);await importGraph(learner,graph('Student circuit stays open'));await openAssignments(learner)
  await assignmentPanel(learner).getByRole('button',{name:'Use assignment Published AND lesson',exact:true}).click();await expect(assignmentPanel(learner).getByRole('region',{name:'Instructor assignment authoring',exact:true})).toHaveCount(0)
  const publicView=parseStructural('AssignmentViewV2',await(await studentContext.request.get(`/api/v2/assignments/${id}`)).json());expect(publicView.document_kind).toBe('student');expect(publicView).not.toHaveProperty('expected_behavior');expect(publicView).not.toHaveProperty('reference_design_graph');expect(publicView.lab_endpoints[0]).not.toHaveProperty('design_port')
  expect([403,404]).toContain((await studentContext.request.get(`/api/v2/assignment-documents/${id}`)).status());await expect(learner.locator('.project-title')).toContainText('Student circuit stays open')
  await title(page,'Unpublished teacher changes');await save(page,3);await expect(assignmentPanel(page).getByLabel('Assignment save status',{exact:true})).toContainText('published revision 2')
  await assignmentPanel(learner).getByRole('button',{name:'Refresh published assignments',exact:true}).click();await expect(assignmentPanel(learner).getByRole('button',{name:'Use assignment Published AND lesson',exact:true})).toBeVisible();expect((await(await studentContext.request.get(`/api/v2/assignments/${id}`)).json()).title).toBe('Published AND lesson')
  await assignmentPanel(page).getByRole('button',{name:'Publish saved assignment',exact:true}).click();await expect(assignmentPanel(page).getByLabel('Assignment save status',{exact:true})).toContainText('published revision 4')
  const other=await teacherContext.newPage();await other.goto(`/assignment-documents/${id}`);await expect(assignmentPanel(other).getByLabel('Assignment save status',{exact:true})).toContainText('revision 4')
  await title(page,'First author update');await save(page,5);await title(other,'Keep conflicting local answers');await assignmentPanel(other).getByRole('button',{name:'Save assignment draft',exact:true}).click();await expect(assignmentPanel(other).getByLabel('Assignment save status',{exact:true})).toContainText('conflict');await expect(assignmentPanel(other).getByLabel('Assignment title',{exact:true})).toHaveValue('Keep conflicting local answers')
  await assignmentPanel(other).getByRole('button',{name:'Keep conflicting assignment changes',exact:true}).click();await assignmentPanel(other).getByRole('button',{name:'Reload assignment draft',exact:true}).click();await assignmentPanel(other).getByRole('button',{name:'Keep assignment changes',exact:true}).click();await expect(assignmentPanel(other).getByLabel('Assignment title',{exact:true})).toHaveValue('Keep conflicting local answers')
  await assignmentPanel(other).getByRole('button',{name:'Fork assignment draft',exact:true}).click();const forkId=await assignmentPanel(other).getByLabel('Assignment ID',{exact:true}).inputValue();expect(forkId).not.toBe(id);await save(other,1)
  expect((await(await teacherContext.request.get(`/api/v2/assignment-documents/${id}`)).json()).revision).toBe(5);expect((await(await teacherContext.request.get(`/api/v2/assignment-documents/${forkId}`)).json()).definition.expected_behavior).toEqual(privateDocument.definition.expected_behavior)
  await expect(canvas).toHaveAttribute('data-w6-canvas','preserved');await expect(page.locator('.project-title')).toContainText('AND working circuit')
 }finally{await teacherContext.close();await studentContext.close();await setup.context.close()}
})

test('a student submits typed pre-run vectors to the real virtual AND circuit and restores captured history without replaying Run',async({page,browser,context})=>{
 test.setTimeout(90_000)
 test.skip(!nativeProjection, 'Requires the selected native CircuitGraph 1.3 fixture')
 const requests:{method:string;path:string;status:number;requestId:string|null}[]=[]
 let creates=0,runs=0,serverHellos=0
 let webSocketFrames=0
 await page.addInitScript(()=>{
  const NativeWebSocket=window.WebSocket
  window.WebSocket=class extends NativeWebSocket {
   constructor(url:string|URL,protocols?:string|string[]){
    super(url,protocols)
    if(new URL(this.url).pathname!=='/ws/events')return
    const disconnect=()=>{if(this.readyState===NativeWebSocket.OPEN)this.close(4000,'CIRNET reconnect test')}
    window.addEventListener('cirnet-test-disconnect-events',disconnect)
    this.addEventListener('close',()=>window.removeEventListener('cirnet-test-disconnect-events',disconnect),{once:true})
   }
  }
 })
 page.on('websocket',socket=>{
  if(new URL(socket.url()).pathname!=='/ws/events')return
  socket.on('framereceived',({payload})=>{
   webSocketFrames++
   if(typeof payload==='string'&&JSON.parse(payload).type==='hello')serverHellos++
  })
 })
 page.on('response',response=>{
  const path=new URL(response.url()).pathname
  const method=response.request().method()
  if(method==='POST'&&(path===experimentCreatePath||/^\/api\/experiments\/[^/]+\/run$/.test(path)))
   requests.push({method,path,status:response.status(),requestId:response.headers()['x-request-id']??null})
 })
 const setup=await admin(browser),student=await createUser(setup.context,setup.session.csrf_token,'STUDENT'),id=`and-${randomUUID()}`
 try{
  const reference = JSON.parse(await readFile(nativeProjection!, 'utf8'))
  const headers = {Origin:origin,'X-CIRNET-CSRF':setup.session.csrf_token}
  const assignmentPath = `/api/v3/assignment-documents/${id}`
  const created = await setup.context.request.post('/api/v3/assignment-documents', { headers, data: { definition: {
    schema_version: '3.0', assignment_id: id, title: 'Capture AND exercise', assessment_policy: 'FUNCTIONAL_ONLY',
    lab_endpoints: [], reference_design_graph: reference,
    expected_behavior: { expected_signals: [{ signal: 'L.sense', time_ns: 70, value: 1 }] },
  } } })
  expect(created.status()).toBe(201)
  expect(await created.json()).toMatchObject({revision:1,published:false})
  const published = await setup.context.request.patch(assignmentPath + '/publication', { headers, data:{base_revision:1,published:true} })
  expect(published.status()).toBe(200)
  expect(await published.json()).toMatchObject({published_revision:2,published:true})
  await login(page,student)
  const publicResponse = await context.request.get(`/api/v3/assignments/${id}`)
  expect(publicResponse.status()).toBe(200)
  const publicView = await publicResponse.json()
  expect(publicView.document_kind).toBe('student')
  expect(publicView).not.toHaveProperty('expected_behavior')
  expect(publicView).not.toHaveProperty('reference_design_graph')
  expect([403,404]).toContain((await context.request.get(assignmentPath)).status())

  const canvas=page.getByLabel('Three-dimensional circuit workspace',{exact:true})
  await canvas.evaluate(element=>element.setAttribute('data-w6-canvas','history-preserved'))
  const circuit = await saveNativeCircuit(page,nativeProjection!)
  const dialog = virtualDialog(page)
  await dialog.getByLabel('Assignment', {exact:true}).selectOption(id)
  await dialog.getByLabel('Duration (ns)', {exact:true}).fill('100')
  await dialog.getByLabel('Signal names (comma-separated)', {exact:true}).fill('L.sense')
  const maximum = dialog.getByLabel('Maximum digital events', {exact:true})
  for (const invalid of ['0', '1.5', '1000001']) {
    await maximum.fill(invalid)
    await expect(runSavedCircuit(page)).toBeDisabled()
  }
  await maximum.fill('100')
  const vectors = [
    {time_ns:20,inputs:{'SW1.q':0}}, {time_ns:40,inputs:{'SW2.q':1}},
    {time_ns:60,inputs:{'SW1.q':1}}, {time_ns:80,inputs:{'SW2.q':0}},
  ]
  await dialog.getByLabel('Test vectors (JSON)', {exact:true}).fill(JSON.stringify(vectors))
  await expect(dialog.getByText('Capture trigger is unavailable for Virtual Digital.', {exact:true})).toBeVisible()
  let captureCreate!:(value:{record:ExperimentRecord})=>void,rejectCreate!:(reason:unknown)=>void,createPosts=0
  const actualCreate=new Promise<{record:ExperimentRecord}>((resolve,reject)=>{captureCreate=resolve;rejectCreate=reject})
  await page.route(url=>url.pathname===experimentCreatePath,async route=>{
   if(route.request().method()!=='POST'){await route.continue();return}
   try{
    createPosts++
    // Read the real committed server response before the page can navigate.
    // A page Response body can disappear from Chromium after navigation.
    const response=await route.fetch({maxRetries:0,timeout:10_000});expect(response.status()).toBe(201)
    const submitted=route.request().postDataJSON()
    expectSavedRevision(submitted,circuit)
    expect(submitted.assignment_id).toBe(id)
    expect(submitted.capture_config).toEqual({signals:['L.sense'],duration_ns:100,max_events:100})
    expect(submitted.test_vectors).toEqual(vectors)
    expect(submitted).not.toHaveProperty('generator_config')
    expect(submitted).not.toHaveProperty('clock_config')
    const record=parseStructural('ExperimentRecord',await response.json())
    captureCreate({record})
    await route.fulfill({response})
   }catch(error){rejectCreate(error);throw error}
  })
  await runSavedCircuit(page).click()
  const {record}=await actualCreate
  expect(record.assignment_id).toBe(id)
  expect(createPosts).toBe(1)
  await expect(dialog).toBeHidden()
  await expect.poll(async()=> (await(await context.request.get(`/api/experiments/${record.experiment_id}`)).json()).state,{timeout:30_000}).toBe('COMPLETE')
  const result=parseStructural('ExperimentRecord',await(await context.request.get(`/api/experiments/${record.experiment_id}`)).json());expect(result.capture?.available).toBe(true);expect(result.functional_verification?.status).toBe('PASS');expect(result.functional_verification).not.toHaveProperty('expected_signals')
  const metadata=result.capture
  if(!metadata?.payload_ref)throw new Error('The experiment has no readable NCAP payload')
  const response=await context.request.get(metadata.payload_ref, {
    headers: {Accept:'application/vnd.cirnet.capture; version=1'},
  })
  expect(response.status()).toBe(200)
  const bytes=await response.body()
  const captureSha256=createHash('sha256').update(bytes).digest('hex')
  expect(captureSha256).toBe(metadata.sha256)
  const decoded=decodeDigitalCapture(Uint8Array.from(bytes).buffer,metadata)
  expect(decoded.samples).toEqual([
   {signal:'L.sense',time_ns:0,value:'X'},
   {signal:'L.sense',time_ns:6,value:0},
   {signal:'L.sense',time_ns:66,value:1},
   {signal:'L.sense',time_ns:86,value:0},
  ])
  await history(page);await historyPanel(page).getByRole('button',{name:'Refresh execution history',exact:true}).click();await historyPanel(page).getByRole('button',{name:`Read experiment ${record.experiment_id}`,exact:true}).click();await expect(page).toHaveURL(new RegExp(`/experiments/${record.experiment_id}$`));await expect(historyPanel(page).getByLabel('Evidence access',{exact:true})).toContainText('Read-only history')
  await historyPanel(page).getByRole('button',{name:'Open selected capture',exact:true}).click();await expect(page.getByRole('img',{name:'Observed digital event traces',exact:true})).toBeVisible();await expect(page.locator('path.observed-trace[data-signal="L.sense"]')).toHaveAttribute('d',/V/)
  await expect(canvas).toHaveAttribute('data-w6-canvas','history-preserved')
  page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname===experimentCreatePath)creates++;if(request.method()==='POST'&&/\/run$/.test(new URL(request.url()).pathname))runs++})
  const beforeReconnect=serverHellos
  expect(beforeReconnect).toBeGreaterThan(0)
  await page.evaluate(()=>window.dispatchEvent(new Event('cirnet-test-disconnect-events')))
  await expect.poll(()=>serverHellos).toBeGreaterThan(beforeReconnect)
  await expectEventConnection(page)
  await expect(historyPanel(page).getByRole('region',{name:'Selected experiment evidence',exact:true})).toContainText(record.experiment_id)
  expect(creates).toBe(0);expect(runs).toBe(0)
  await page.reload();await expect(historyPanel(page).getByRole('region',{name:'Selected experiment evidence',exact:true})).toContainText(record.experiment_id);await expect(historyPanel(page).getByLabel('Evidence access',{exact:true})).toContainText('Read-only history');await historyPanel(page).getByRole('button',{name:'Open selected capture',exact:true}).click();await expect(page.getByRole('img',{name:'Observed digital event traces',exact:true})).toBeVisible();expect(creates).toBe(0);expect(runs).toBe(0)
  expect(webSocketFrames).toBeGreaterThan(0)
  expect(requests).toEqual([
   {method:'POST',path:experimentCreatePath,status:201,requestId:expect.any(String)},
   {method:'POST',path:`/api/experiments/${record.experiment_id}/run`,status:200,requestId:expect.any(String)},
  ])
  const screenshot=test.info().outputPath('native-virtual-and.png')
  await page.screenshot({path:screenshot})
  console.log(JSON.stringify({experimentId:record.experiment_id,captureId:metadata.capture_id,captureSha256,
   sampleCount:decoded.sample_count,samples:decoded.samples,state:result.state,replayedCreate:creates,replayedRun:runs,
   utc:new Date().toISOString(),webSocketFrames,reconnected:true,requests,circuit,vectors}))
 }finally{await setup.context.close()}
})

test('Stop during a real committed Create with a lost acknowledgement resolves identity and never sends Run',async({page,context})=>{
 test.setTimeout(90_000)
 test.skip(!nativeProjection, 'Requires the selected native CircuitGraph 1.3 fixture')
 await login(page,{username:'e2e_admin',password:process.env.CIRNET_E2E_ADMIN_PASSWORD!})
 const circuit=await saveNativeCircuit(page,nativeProjection!)
 let committed!:(value:ExperimentRecord)=>void,release!:()=>void
 const actualCreate=new Promise<ExperimentRecord>(resolve=>committed=resolve)
 const allowLoss=new Promise<void>(resolve=>release=resolve)
 const creates:string[]=[],runs:string[]=[],stops:string[]=[]
 page.on('request',request=>{
  if(request.method()!=='POST')return
  const path=new URL(request.url()).pathname
  if(path===experimentCreatePath)creates.push(path)
  if(/\/run$/.test(path))runs.push(path)
  if(/\/stop$/.test(path))stops.push(path)
 })
 await page.route(url=>url.pathname===experimentCreatePath,async route=>{
  if(route.request().method()!=='POST')return route.continue()
  expectSavedRevision(route.request().postDataJSON(),circuit)
  const response=await route.fetch({maxRetries:0})
  expect(response.status()).toBe(201)
  committed(parseStructural('ExperimentRecord',await response.json()))
  await allowLoss
  await route.abort('connectionreset')
 })
 try{
  await runSavedCircuit(page).click()
  const record=await actualCreate
  const experimentPath=`/api/experiments/${record.experiment_id}`
  expect((await context.request.get(experimentPath)).status()).toBe(200)
  await virtualDialog(page).getByRole('button',{name:'Stop',exact:true}).click()
  release()
  await expect.poll(async()=> (await(await context.request.get(experimentPath)).json()).state,{timeout:30_000}).toBe('COMPLETE')
  await virtualDialog(page).getByRole('button',{name:'Close',exact:true}).click()
  await history(page)
  await historyPanel(page).getByRole('button',{name:'Refresh execution history',exact:true}).click()
  await expect(historyPanel(page).getByRole('button',{name:`Read experiment ${record.experiment_id}`,exact:true})).toBeVisible()
  expect(creates).toEqual([experimentCreatePath])
  expect(stops).toEqual([experimentPath + '/stop'])
  expect(runs).toEqual([])
 }finally{release()}
})

test('hard reload after a committed Create observes its durable key without replaying Run or restoring control',async({page,context})=>{
 test.setTimeout(90_000)
 test.skip(!nativeProjection, 'Requires the selected native CircuitGraph 1.3 fixture')
 await login(page,{username:'e2e_admin',password:process.env.CIRNET_E2E_ADMIN_PASSWORD!})
 const circuit=await saveNativeCircuit(page,nativeProjection!)
 let committed!:(value:{record:ExperimentRecord;key:string})=>void,release!:()=>void,creates=0,runs=0
 const operationReads:string[]=[]
 const actualCreate=new Promise<{record:ExperimentRecord;key:string}>(resolve=>committed=resolve),lostResponse=new Promise<void>(resolve=>release=resolve)
 page.on('request',request=>{const path=new URL(request.url()).pathname;if(request.method()==='POST'&&path===experimentCreatePath)creates++;if(request.method()==='POST'&&/\/run$/.test(path))runs++;if(request.method()==='GET'&&path.startsWith('/api/operations/'))operationReads.push(path)})
 await page.route(url=>url.pathname===experimentCreatePath,async route=>{
  if(route.request().method()!=='POST'){await route.continue();return}
  expectSavedRevision(route.request().postDataJSON(),circuit)
  const key=await route.request().headerValue('Idempotency-Key')
  expect(key).toBeTruthy()
  const response=await route.fetch({maxRetries:0});expect(response.status()).toBe(201)
  committed({record:parseStructural('ExperimentRecord',await response.json()),key:key!})
  await lostResponse
  try{await route.abort('connectionreset')}catch{/* The navigation may already have cancelled the lost response. */}
 })
 await runSavedCircuit(page).click()
 const {record,key}=await actualCreate
 try{
  const tracked=await page.evaluate(()=>JSON.parse(localStorage.getItem('cirnet.pending-observations.v1')??'[]') as {key:string;kind:string}[])
  expect(tracked).toContainEqual(expect.objectContaining({key,kind:'create'}))
  await page.reload()
 }finally{release()}
 await expectEventConnection(page)
 await expect.poll(()=>operationReads).toContain(`/api/operations/${key}`)
 await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('cirnet.pending-observations.v1')??'[]').length)).toBe(0)
 await history(page);await expect(historyPanel(page).getByRole('region',{name:'Current owned execution',exact:true})).toContainText(record.experiment_id)
 await expect(historyPanel(page).getByLabel('Evidence access',{exact:true})).toContainText('only by an acknowledged Run in this tab')
 expect(creates).toBe(1);expect(runs).toBe(0)
 expect((await(await context.request.get(`/api/experiments/${record.experiment_id}`)).json()).state).toBe('CREATED')
 const lockHolder=await context.newPage();await lockHolder.goto('/');await expectEventConnection(lockHolder)
 await lockHolder.evaluate(()=>{
  const holder=globalThis as typeof globalThis&{releaseStopTrackingLock?:()=>void;stopTrackingLockHeld?:boolean}
  void navigator.locks.request('netcircuit.pending-observations.v1',()=>new Promise<void>(resolve=>{holder.releaseStopTrackingLock=()=>{holder.stopTrackingLockHeld=false;resolve()};holder.stopTrackingLockHeld=true}))
 })
 try{
  await expect.poll(()=>lockHolder.evaluate(()=>(globalThis as typeof globalThis&{stopTrackingLockHeld?:boolean}).stopTrackingLockHeld)).toBe(true)
  await historyPanel(page).getByRole('button',{name:'Stop current owned execution',exact:true}).click()
  await expect.poll(async()=>(await(await context.request.get(`/api/experiments/${record.experiment_id}`)).json()).state).toBe('COMPLETE')
  expect(await lockHolder.evaluate(()=>(globalThis as typeof globalThis&{stopTrackingLockHeld?:boolean}).stopTrackingLockHeld)).toBe(true)
 }finally{await lockHolder.evaluate(()=>(globalThis as typeof globalThis&{releaseStopTrackingLock?:()=>void}).releaseStopTrackingLock?.());await lockHolder.close()}
})
