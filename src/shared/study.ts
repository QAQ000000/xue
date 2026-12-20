export type StudyKind = 'trace' | 'word' | 'sentence' | 'listen' | 'read' | 'beat' | 'pair' | 'input'
export type StudySource = 'lesson' | 'mistakes' | 'weakness'
export type StudyPlacement = 'warmup' | 'reappearance'
export type StudyOutcome = 'introduced' | 'correct' | 'incorrect' | 'hint' | 'hint_correct' | 'hint_incorrect' | 'revealed' | 'skipped' | 'trace_failed'
export interface StudyQuestion {
  id: string
  stageId: string
  lessonId: string
  version: number
  kind: StudyKind
  knowledgeIds: string[]
  target?: string
  options?: string[]
  word?: string
  prompt?: string
  key?: string
  keys?: string[]
  supplement?: boolean
  placement?: StudyPlacement
}
export interface StudyEvent {
  question: StudyQuestion
  outcome: StudyOutcome
  round: number
  answer?: string
  expected?: string
  score?: number
  immediateRetry?: boolean
  instanceId: string
}
export interface StudyStats {
  firstCorrect: number
  firstWrong: number
  hints: number
  retryCorrect: number
  reappearanceCorrect?: number
  legacyAssisted?: number
  revealed: number
  skipped: number
  assessed: number
  pending: number
  pairs?: PairStats
}
export interface PairStats {
  total: number
  firstCorrect: number
  firstWrong: number
  retryCorrect: number
}
export type MistakeStatus = 'pending' | 'consolidating' | 'mastered'
export interface StudyMistake {
  question: StudyQuestion
  expected?: string | null
  lastAnswer?: string | null
  errors: number
  hints: number
  skips: number
  reveals: number
  failures: number
  lastErrorAt: string
  lastReviewedAt?: string | null
  status: MistakeStatus
  streak: number
}
