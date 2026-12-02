import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPinia } from 'pinia'
import { dispatch, loadSfc } from '../helpers/vueSfc'
import { mockBrowserFetch, nativeTarget, projection } from './nativeProjectFixtures'
import { flushProjectView, memoryRecovery, mountProjectView } from './nativeRecoveryFixtures'
import { keepNativeDraft, readNativeDraft, transferNativeGuestDrafts } from '../../src/services/recovery/nativeDrafts'

test('native Project Manager restores authored bytes explicitly, saves the exact basis and fences stale drafts', async context => {
  const fixture = await readFile('e2e/lab/fixtures/native-and/schematic.cirsch', 'utf8')
  const authored = JSON.parse(fixture)
  authored.payload.initial_controls[0].value = '0'
  const draft = JSON.stringify(authored)
  authored.payload.initial_controls[0].value = '1'
  const staleDraft = JSON.stringify(authored)
  const { databases } = memoryRecovery(context)
  Object.defineProperties(globalThis, {
    Document: { configurable: true, value: class Document {} },
    ShadowRoot: { configurable: true, value: class ShadowRoot {} },
  })
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'Document')
    Reflect.deleteProperty(globalThis, 'ShadowRoot')
  })
  const requests: Record<string, unknown>[] = []
  let contents = fixture
  let manifestRevision = nativeTarget.manifestRevision, documentRevision = nativeTarget.documentRevision
  const scope = 'test-root'
  const summary = () => ({
    project_id: 'local-project', name: 'Native laboratory', manifest_revision: manifestRevision, recovery_scope: scope,
    documents: [{ id: 'schematic', kind: 'schematic', title: 'Schematic', links: [] }],
  })
  const basis = () => ({
    manifest_revision: manifestRevision,
    document_revision: documentRevision,
    resource_revisions: { schematic: documentRevision, library: 'e'.repeat(64) },
  })
  mockBrowserFetch(context, async (url, options) => {
    assert.equal(String(url), 'http://127.0.0.1:18173/project')
    const request = JSON.parse(String(options?.body))
    requests.push(request)
    if (request.action === 'open') return Response.json(summary())
    if (request.action === 'read') return Response.json({ ...basis(), contents })
    if (request.action === 'save') {
      assert.deepEqual(request, { action: 'save', id: 'schematic', ...basis(), contents: draft })
      contents = request.contents
      manifestRevision = 'f'.repeat(64)
      documentRevision = '9'.repeat(64)
      return Response.json(summary())
    }
    if (request.action === 'project') return Response.json({ graph: JSON.stringify(projection({
      ...nativeTarget, manifestRevision, documentRevision,
    })) })
    throw new Error('Unexpected native operation')
  })

  const panel = await loadSfc('components/workbench/execution/NativeProjectPanel.vue')
  const pinia = createPinia()
  const open = async () => {
    const view = mountProjectView(panel, pinia, { locked: false })
    view.input(view.find('input', 'type', 'password'), nativeTarget.token)
    dispatch(view.button('Open native project')!, 'onClick')
    await flushProjectView()
    dispatch(view.find('select', 'aria-label', 'Native document'), 'onChange', 'schematic')
    await flushProjectView()
    return view
  }
  const textarea = (view: Awaited<ReturnType<typeof open>>) =>
    view.all().find(node => node.tag === 'textarea' && node.props.rows === '7')!
  const value = (view: Awaited<ReturnType<typeof open>>) => Reflect.get(textarea(view), 'value')

  let view = await open()
  try {
    assert.equal(value(view), fixture)
    view.input(textarea(view), draft)
    await flushProjectView()
    assert.ok(view.text().includes('Recovery copy saved in this browser.'))
    assert.equal(view.button('Generate CircuitGraph 1.3')?.props.disabled, true)
    assert.deepEqual(requests.map(request => request.action), ['open', 'read'])

    view.app.unmount()
    view = await open()
    assert.ok(view.button('Restore native draft'))
    assert.equal(value(view), fixture, 'opening a native document does not apply its recovery draft')
    dispatch(view.button('Restore native draft')!, 'onClick')
    await flushProjectView()
    assert.equal(value(view), draft)
    assert.equal(contents, fixture)

    dispatch(view.button('Save native document')!, 'onClick')
    await flushProjectView()
    assert.equal(contents, draft)
    assert.ok(view.text().includes('Native document saved.'))
    assert.equal(databases.get('cirnet-native-document-recovery')?.size, 0)
    dispatch(view.button('Generate CircuitGraph 1.3')!, 'onClick')
    await flushProjectView()
    assert.deepEqual(requests.at(-1), {
      action: 'project', schematic: 'schematic', assembly: null,
      manifest_revision: manifestRevision, document_revision: documentRevision,
    })

    view.input(textarea(view), staleDraft)
    await flushProjectView()
    view.app.unmount()
    documentRevision = '8'.repeat(64)
    view = await open()
    assert.equal(view.button('Restore native draft'), undefined)
    assert.ok(view.text().includes('Recovery draft from an earlier revision'))
    assert.equal(value(view), draft)
    assert.equal(view.button('Save native document')?.props.disabled, true)
    assert.equal(requests.filter(request => request.action === 'save').length, 1)
  } finally {
    view.app.unmount()
  }
})

test('native guest transfer retains exact bytes and revisions without overwriting a conflicting account draft', async context => {
  memoryRecovery(context)
  const scope = (actor: string, folder = 'local-root') => JSON.stringify([actor, folder, 'project'])
  const guest = scope('guest-session'), recipient = scope('account'), other = scope('other-guest')
  const revision = 'a'.repeat(64)
  await keepNativeDraft(guest, 'schematic', revision, 'exact draft\n')
  await keepNativeDraft(guest, 'assembly', revision, 'guest assembly')
  await keepNativeDraft(recipient, 'assembly', revision, 'account assembly')
  await keepNativeDraft(other, 'schematic', revision, 'unrelated draft')

  assert.deepEqual(await transferNativeGuestDrafts('guest-session', 'account'), { moved: 1, conflicts: 1 })
  assert.equal((await readNativeDraft(recipient, 'schematic'))?.contents, 'exact draft\n')
  assert.equal((await readNativeDraft(recipient, 'schematic'))?.documentRevision, revision)
  assert.equal(await readNativeDraft(guest, 'schematic'), undefined)
  assert.equal((await readNativeDraft(guest, 'assembly'))?.contents, 'guest assembly')
  assert.equal((await readNativeDraft(recipient, 'assembly'))?.contents, 'account assembly')
  assert.equal((await readNativeDraft(other, 'schematic'))?.contents, 'unrelated draft')
})
