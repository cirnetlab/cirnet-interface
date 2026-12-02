import { expectEventConnection } from '../helpers/workbench-ui'
import { benchPlacement, nativeBoard, openAssemblyFixture } from '../helpers/native-assembly-fixture'
import {test,expect} from '@playwright/test'

type ContextProbe={gl:WebGL2RenderingContext;extension:WEBGL_lose_context;draws:number;successfulDraws:number;losses:number;restores:number;trustedLoss:boolean;trustedRestore:boolean}
type ProbedCanvas=HTMLCanvasElement&{contextProbe?:ContextProbe}

test('native WebGL recovery resumes drawing with the same canvas, authored bytes and history',async({page},testInfo)=>{
 test.setTimeout(120_000)
 const token = process.env.CIRNET_E2E_NATIVE_PROJECT_TOKEN
 test.skip(!token || !process.env.CIRNET_E2E_STANDARD_CATALOG, 'Requires the native project helper and selected catalog')
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message))
 await page.goto('/');await expectEventConnection(page)
 const project = page.getByRole('region', { name: 'Native project', exact: true })
 const board = benchPlacement('BOARD', 'board', [0, 0, 0])
 await openAssemblyFixture(page, { instances: [board], boards: [nativeBoard(board.id)] })
 const assembly = project.getByRole('region', { name: 'Native 3D assembly' })
 const canvas = assembly.getByLabel('Assembly placement origins', { exact: true })
 const placements = assembly.getByRole('combobox', { name: 'Assembly placement', exact: true })
 await placements.selectOption(board.id)
 const model = await placements.inputValue()
 const contents = project.getByLabel('Native document contents')
 const original = await contents.inputValue()
 await canvas.press('ArrowRight')
 await expect(project.getByRole('status')).toHaveText('Native graphical edit saved.')
 await page.getByRole('button', { name: 'Move', exact: true }).click()
 const before = await contents.inputValue()
 expect(before).not.toBe(original)
 await assembly.evaluate(element => element.setAttribute('data-recovery-ui', 'same'))
 await canvas.evaluate(element=>{
  const canvas=element as ProbedCanvas,gl=canvas.getContext('webgl2')
  if(!gl||gl.isContextLost())throw new Error('An active native WebGL2 context is required.')
  const extension=gl.getExtension('WEBGL_lose_context');if(!extension)throw new Error('Native WEBGL_lose_context is required by this release gate.')
  const probe:ContextProbe={gl,extension,draws:0,successfulDraws:0,losses:0,restores:0,trustedLoss:false,trustedRestore:false};canvas.contextProbe=probe;canvas.dataset.recoveryCanvas='same'
  canvas.addEventListener('webglcontextlost',event=>{probe.losses++;probe.trustedLoss=event.isTrusted})
  canvas.addEventListener('webglcontextrestored',event=>{probe.restores++;probe.trustedRestore=event.isTrusted})
  // Observe the real methods and always invoke their original native implementation.
  const observed=(draw:()=>void)=>{draw();probe.draws++;if(!gl.isContextLost()&&gl.getError()===gl.NO_ERROR)probe.successfulDraws++}
  const elements=gl.drawElements.bind(gl),arrays=gl.drawArrays.bind(gl),elementsInstanced=gl.drawElementsInstanced.bind(gl),arraysInstanced=gl.drawArraysInstanced.bind(gl)
  gl.drawElements=(...args:Parameters<WebGL2RenderingContext['drawElements']>)=>observed(()=>elements(...args))
  gl.drawArrays=(...args:Parameters<WebGL2RenderingContext['drawArrays']>)=>observed(()=>arrays(...args))
  gl.drawElementsInstanced=(...args:Parameters<WebGL2RenderingContext['drawElementsInstanced']>)=>observed(()=>elementsInstanced(...args))
  gl.drawArraysInstanced=(...args:Parameters<WebGL2RenderingContext['drawArraysInstanced']>)=>observed(()=>arraysInstanced(...args))
 })
 await page.getByRole('button',{name:'Zoom Out',exact:true}).click();await expect.poll(()=>canvas.evaluate(element=>(element as ProbedCanvas).contextProbe!.successfulDraws)).toBeGreaterThan(0)
 await canvas.evaluate(element=>(element as ProbedCanvas).contextProbe!.extension.loseContext())
 await expect.poll(()=>canvas.evaluate(element=>{const probe=(element as ProbedCanvas).contextProbe!;return {lost:probe.gl.isContextLost(),events:probe.losses,trusted:probe.trustedLoss}})).toEqual({lost:true,events:1,trusted:true})
 await expect(assembly.getByText('Graphics context interrupted.', { exact: false })).toBeVisible()
 const drawsAtLoss=await canvas.evaluate(element=>(element as ProbedCanvas).contextProbe!.successfulDraws)
 await canvas.evaluate(element=>(element as ProbedCanvas).contextProbe!.extension.restoreContext())
 await expect.poll(()=>canvas.evaluate(element=>{const probe=(element as ProbedCanvas).contextProbe!;return {lost:probe.gl.isContextLost(),events:probe.restores,trusted:probe.trustedRestore}})).toEqual({lost:false,events:1,trusted:true})
 await expect.poll(()=>canvas.evaluate(element=>(element as ProbedCanvas).contextProbe!.successfulDraws)).toBeGreaterThan(drawsAtLoss)
 await expect(assembly.getByText('Graphics context interrupted.', { exact: false })).toHaveCount(0)
 await expect(canvas).toHaveAttribute('data-recovery-canvas', 'same')
 await expect(assembly).toHaveAttribute('data-recovery-ui', 'same')
 await expect(placements).toHaveValue(model)
 await expect(page.getByRole('button', { name: 'Move', exact: true })).toHaveAttribute('aria-pressed', 'true')
 await expect(contents).toHaveValue(before)
 await project.getByRole('button', { name: 'Undo native edit' }).click()
 await expect(contents).toHaveValue(original)
 await project.getByRole('button', { name: 'Redo native edit' }).click()
 await expect(contents).toHaveValue(before)
 expect(errors).toEqual([])
 const evidence=await canvas.evaluate(element=>{const probe=(element as ProbedCanvas).contextProbe!;return {extension:'WEBGL_lose_context',contextLost:probe.gl.isContextLost(),losses:probe.losses,restores:probe.restores,trustedLoss:probe.trustedLoss,trustedRestore:probe.trustedRestore,nativeDrawCalls:probe.draws,successfulNativeDrawCalls:probe.successfulDraws}})
 await testInfo.attach('native-webgl-recovery',{body:Buffer.from(JSON.stringify({...evidence,successfulDrawsBeforeLoss:drawsAtLoss})),contentType:'application/json'})
})
