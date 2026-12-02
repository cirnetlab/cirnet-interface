import { IndexedDbRecoveryStorage } from './indexedDb'

interface NativeDraft {
  principalId: string
  draftId: string
  documentRevision: string
  contents: string
}

const storage = new IndexedDbRecoveryStorage({ databaseName: 'cirnet-native-document-recovery' })
const maxDraftBytes = 2_100_000
const maxDrafts = 8
const encoder = new TextEncoder()

function nativeDraft(value: unknown): value is NativeDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as Partial<NativeDraft>
  return typeof draft.principalId === 'string' && typeof draft.draftId === 'string' &&
    typeof draft.documentRevision === 'string' && typeof draft.contents === 'string'
}

const key = (draft: NativeDraft, scope: string, id: string) =>
  draft.principalId === scope && draft.draftId === id

export async function readNativeDraft(scope: string, id: string) {
  return (await storage.read()).filter(nativeDraft).find(draft => key(draft, scope, id))
}

export async function keepNativeDraft(scope: string, id: string, documentRevision: string, contents: string) {
  if (encoder.encode(contents).length > maxDraftBytes) throw new Error('The recovery draft exceeds its size limit.')
  await storage.update(rows => {
    const sameDocument = rows.filter(nativeDraft).find(draft => key(draft, scope, id))
    if (sameDocument && sameDocument.documentRevision !== documentRevision) {
      throw new Error('A recovery draft already exists for a different saved revision.')
    }
    const retained = rows.filter(row => !nativeDraft(row) || !key(row, scope, id))
    if (retained.length >= maxDrafts) throw new Error('Native document recovery storage is full.')
    return [...retained, { principalId: scope, draftId: id, documentRevision, contents } satisfies NativeDraft]
  })
}

export function discardNativeDraft(scope: string, id: string, documentRevision: string, contents: string) {
  return storage.update(rows => rows.filter(row => !nativeDraft(row) ||
    !key(row, scope, id) || row.documentRevision !== documentRevision || row.contents !== contents))
}

export async function transferNativeGuestDrafts(source: string, recipient: string) {
  const result = { moved: 0, conflicts: 0 }
  if (!source || !recipient || source === recipient) return result
  await storage.update(rows => rows.map(row => {
    if (!nativeDraft(row)) return row
    let scope: unknown
    try { scope = JSON.parse(row.principalId) } catch { return row }
    if (!Array.isArray(scope) || scope.length !== 3 || scope[0] !== source ||
        typeof scope[1] !== 'string' || typeof scope[2] !== 'string') return row
    const target = JSON.stringify([recipient, scope[1], scope[2]])
    if (rows.some(existing => nativeDraft(existing) && key(existing, target, row.draftId))) {
      result.conflicts++
      return row
    }
    result.moved++
    return { ...row, principalId: target }
  }))
  return result
}
