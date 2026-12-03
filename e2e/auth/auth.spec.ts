import { expectEventConnection } from '../helpers/workbench-ui'
import { test,expect,type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { sessionCookies } from '../helpers/session-cookies'
import { benchPlacement, nativeBoard, openAssemblyFixture } from '../helpers/native-assembly-fixture'
import { workspaceCanvas } from '../helpers/native-scene'

const workspace = (page: Page) => page.getByRole('main', { name: 'Circuit workbench', exact: true })

async function openNativeAssembly(page: Page) {
  if (!process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN || !process.env.CIRNET_E2E_STANDARD_CATALOG) {
    throw new Error('Select a disposable native project helper and the standard catalog for this browser test.')
  }
  const board = benchPlacement('AUTH-BOARD', 'board', [0, 0, 0])
  await openAssemblyFixture(page, { instances: [board], boards: [nativeBoard(board.id)] })
  await expect(workspaceCanvas(page)).toBeVisible()
}

const password=()=>`test-${randomUUID()}`
async function account(page:Page) {await page.getByRole('button',{name:'Open account',exact:true}).click()}
async function login(page:Page,username:string,secret:string) {
  await account(page)
  await page.getByLabel('Username',{exact:true}).fill(username)
  await page.getByLabel('Password',{exact:true}).fill(secret)
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()
}
async function createUser(page:Page,username:string,secret:string,role:'STUDENT'|'INSTRUCTOR') {
  await page.getByLabel('New username',{exact:true}).fill(username)
  await page.getByLabel('Display name',{exact:true}).fill(username)
  await page.getByLabel('Initial password',{exact:true}).fill(secret)
  await page.getByLabel('New user role',{exact:true}).selectOption(role)
  await page.getByRole('button',{name:'Create user',exact:true}).click()
  await expect(page.getByLabel(`Role for ${username}`,{exact:true})).toHaveValue(role)
}

test('real login, explicit guest claim and logout preserve the shell and isolate native editor state',async({page,context})=>{
  const projection = process.env.CIRNET_E2E_NATIVE_PROJECTION_FILE
  if (!projection) throw new Error('Select the verified CircuitGraph 1.3 fixture for Virtual Digital.')
  await page.goto('/')
  await openNativeAssembly(page)
  await workspace(page).evaluate(element=>element.setAttribute('data-auth-shell','preserved'))
  const canvas=workspaceCanvas(page)
  const draft=page.getByLabel('Native document contents',{exact:true})
  await draft.fill(await draft.inputValue() + '\n')
  await expect(workspace(page).getByText('Recovery copy saved in this browser.')).toBeVisible()
  const guest=await (await context.request.get('/api/auth/session')).json()
  const headers={Origin:new URL(page.url()).origin,'X-CIRNET-CSRF':guest.csrf_token}
  const project=await context.request.post('/api/projects',{headers,data:{name:'Guest ownership '+randomUUID(),description:''}})
  expect(project.status()).toBe(201)
  const {project_id}=await project.json()
  const saved=await context.request.post(`/api/v3/projects/${project_id}/circuits`,{
    headers,data:{name:'Guest CircuitGraph 1.3',graph:JSON.parse(await readFile(projection,'utf8'))},
  })
  expect(saved.status()).toBe(201)
  const {document_id,revision}=await saved.json()
  const created=await context.request.post('/api/v3/experiments',{headers,data:{
    station_id:'virtual-station-01',circuit_document_id:document_id,circuit_revision:revision,
  }})
  expect(created.status()).toBe(201)
  const experiment=await created.json()
  await login(page,'e2e_admin',process.env.CIRNET_E2E_ADMIN_PASSWORD!)
  await expect(canvas).toHaveCount(0)
  await expect(workspace(page)).toHaveAttribute('data-auth-shell','preserved')
  await expect(page.getByRole('region',{name:'User administration'})).toBeVisible()
  const before=await (await context.request.get('/api/experiments')).json()
  expect(before.some((record:{experiment_id:string})=>record.experiment_id===experiment.experiment_id)).toBe(false)
  await expect(page.getByRole('button',{name:'Claim guest data',exact:true})).toBeDisabled()
  await page.getByLabel('Confirm guest data transfer',{exact:true}).check()
  await page.getByRole('button',{name:'Claim guest data',exact:true}).click()
  await expect(page.getByLabel('Guest data transfer',{exact:true})).toBeHidden()
  const after=await (await context.request.get('/api/experiments')).json()
  expect(after.some((record:{experiment_id:string})=>record.experiment_id===experiment.experiment_id)).toBe(true)
  const cookies=sessionCookies(await context.cookies()),visibleCookies=await page.evaluate(()=>document.cookie)
  for(const cookie of cookies){
    expect(cookie.httpOnly).toBe(true);expect(cookie.sameSite).toBe('Lax');expect(cookie.path).toBe('/')
    expect(visibleCookies).not.toContain(cookie.name)
  }
  const active=await (await context.request.get('/api/auth/session')).json()
  const stored=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}))
  expect(stored).not.toContain(active.csrf_token)
  for(const cookie of cookies)expect(stored).not.toContain(cookie.value)
  await page.getByRole('button',{name:'Sign out',exact:true}).click()
  await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Close account',exact:true}).click()
  await expect(workspace(page)).toHaveAttribute('data-auth-shell','preserved')
  await expect(canvas).toHaveCount(0)
})

test('administrator creates users and revocation clears the student editor without remounting the workbench',async({page,browser})=>{
  const suffix=randomUUID().slice(0,8),student=`student_${suffix}`,instructor=`teacher_${suffix}`,secret=password()
  await page.goto('/');await login(page,'e2e_admin',process.env.CIRNET_E2E_ADMIN_PASSWORD!)
  await createUser(page,student,secret,'STUDENT');await createUser(page,instructor,password(),'INSTRUCTOR')
  const studentContext=await browser.newContext({baseURL:'http://127.0.0.1:14173'}),studentPage=await studentContext.newPage()
  try {
    await studentPage.goto('/');await login(studentPage,student,secret)
    await expect(studentPage.getByRole('region',{name:'User administration'})).toBeHidden()
    await studentPage.getByRole('button',{name:'Close account',exact:true}).click()
    await openNativeAssembly(studentPage)
    const canvas=workspaceCanvas(studentPage)
    await workspace(studentPage).evaluate(element=>element.setAttribute('data-auth-shell','student-preserved'))
    await expectEventConnection(studentPage)
    const denied=await studentContext.request.get('/api/admin/users');expect(denied.status()).toBe(403)
    await page.getByRole('button',{name:`Disable ${student}`,exact:true}).click()
    await expect(page.getByRole('button',{name:`Enable ${student}`,exact:true})).toBeVisible()
    await expect(studentPage.getByRole('button',{name:'Open account',exact:true})).toHaveText('Account')
    await expect(canvas).toHaveCount(0)
    await expect(workspace(studentPage)).toHaveAttribute('data-auth-shell','student-preserved')
    await account(studentPage);await expect(studentPage.getByRole('button',{name:'Sign in',exact:true})).toBeVisible()
  } finally {await studentContext.close()}
})
