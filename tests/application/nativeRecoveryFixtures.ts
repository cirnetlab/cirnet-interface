import type { TestContext } from 'node:test'
import { setImmediate as settledPromises } from 'node:timers/promises'
import { nextTick } from 'vue'
import type { Pinia } from 'pinia'
import type { Component } from 'vue'
import { mountSfc, type HostNode } from '../helpers/vueSfc'

interface StoredRow { key: string; value: unknown }

export function memoryRecovery(context: TestContext) {
  const databases = new Map<string, Map<string, StoredRow>>()
  const source = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const opened: string[] = []
  let rejectWrite = false
  const factory = {
    open(name: string) {
      opened.push(name)
      if (!databases.has(name)) databases.set(name, new Map())
      const database = {
        close() {},
        onversionchange: null,
        transaction(_store: string, mode: IDBTransactionMode) {
          const pending = new Map(databases.get(name))
          let aborted = false
          const transaction = {
            error: null as Error | null,
            oncomplete: null as null | (() => void),
            onabort: null as null | (() => void),
            onerror: null as null | (() => void),
            abort() {
              aborted = true
              queueMicrotask(() => transaction.onabort?.())
            },
            objectStore: () => ({
              getAll() {
                const request = { result: structuredClone([...pending.values()]), onsuccess: null as null | (() => void) }
                queueMicrotask(() => request.onsuccess?.())
                return request
              },
              clear() { pending.clear() },
              put(row: StoredRow) { pending.set(row.key, structuredClone(row)) },
            }),
          }
          setImmediate(() => {
            if (aborted) return
            if (mode === 'readwrite' && rejectWrite) {
              rejectWrite = false
              transaction.error = new Error('quota transaction failed')
              transaction.onerror?.()
              transaction.abort()
              return
            }
            if (mode === 'readwrite') databases.set(name, pending)
            transaction.oncomplete?.()
          })
          return transaction
        },
      }
      const request = { result: database, onsuccess: null as null | (() => void) }
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
  }
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory })
  context.after(() => {
    if (source) Object.defineProperty(globalThis, 'indexedDB', source)
    else Reflect.deleteProperty(globalThis, 'indexedDB')
  })
  return { databases, opened, rejectNextWrite: () => { rejectWrite = true } }
}

export async function flushProjectView() {
  // The project I/O and fake IndexedDB each use an asynchronous completion turn.
  for (let index = 0; index < 4; index++) await settledPromises()
  await nextTick()
}

export function mountProjectView(component: Component, pinia: Pinia, props?: Record<string, unknown>) {
  const listeners = new WeakMap<HostNode, Map<string, EventListener>>()
  const view = mountSfc(component, pinia, props, node => {
    const handlers = new Map<string, EventListener>()
    listeners.set(node, handlers)
    Object.assign(node, {
      value: '',
      getRootNode: () => ({ activeElement: null }),
      addEventListener: (type: string, handler: EventListener) => handlers.set(type, handler),
    })
  })
  return {
    ...view,
    button: (label: string) => view.all().find(node => node.tag === 'button' && node.text.trim() === label),
    input(node: HostNode, value: string) {
      const target = Object.assign(node, { value })
      listeners.get(node)?.get('input')?.({ target } as unknown as Event)
      const input = node.props.onInput as ((event: { target: HostNode }) => void) | undefined
      input?.({ target })
    },
  }
}
