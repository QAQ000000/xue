export class AdminError extends Error {
  constructor(readonly status: number, readonly code: string, readonly messageText?: string) { super(code) }
}

export async function adminApi<T>(url: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...request } = options
  if (json !== undefined) {
    request.body = JSON.stringify(json)
    request.headers = { ...request.headers, 'content-type': 'application/json' }
  }
  const response = await fetch(url, request)
  const result = await response.json()
  if (!response.ok) throw new AdminError(response.status, result.error || 'request_failed', result.message)
  return result as T
}
