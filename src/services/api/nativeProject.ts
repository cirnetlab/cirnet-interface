import { createApiClient } from './client'

const helper = createApiClient({
  baseUrl: 'http://127.0.0.1:18173', credentials: 'omit', sendControlIdentity: false, timeoutMs: 30000,
})

export function nativeProjectRequest<T>(token: string, body: object, signal: AbortSignal): Promise<T> {
  return helper.request('/project', {
    method: 'POST', body, signal,
    headers: { Authorization: 'Bearer ' + token },
    maxResponseBytes: 16_000_000,
    parse: value => value as T,
  })
}
