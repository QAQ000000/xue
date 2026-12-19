import type { Attempt } from './model'

export interface User {
  id: number
  username: string
  nickname: string
  role: 'user' | 'admin'
  streak: number
  checkins: string[]
  today: string
}

export interface ProgressRow {
  lessonId: string
  stageId: string
  currentActivity: number
  completed: boolean
  independentCorrect: number
  assistedCorrect: number
  version: number
  session: Attempt | null
}

interface Stage { id: string; name: string; lessonCount: number }
export interface Grade { id: string; name: string; stages: Stage[] }
export interface Progress { lessons: ProgressRow[]; knowledgeByStage: Record<string, string[]> }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok || result?.error) throw new ApiError(response.status, result?.error || 'request_failed')
  return result as T
}
