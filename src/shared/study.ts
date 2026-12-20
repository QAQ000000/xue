export type StudyKind = 'trace' | 'word' | 'sentence' | 'listen' | 'read' | 'beat' | 'pair' | 'input'
export type StudySource = 'lesson' | 'mistakes' | 'weakness'
export type StudyPlacement = 'warmup' | 'reappearance'
export type StudyOutcome = 'introduced' | 'correct' | 'acceptable' | 'retry_available' | 'incorrect' | 'hint' | 'hint_correct' | 'hint_incorrect' | 'revealed' | 'skipped' | 'trace_failed'
export const studyErrorReasons = [
  'choice_wrong', 'glyph_confusion', 'sound_confusion', 'pair_mismatch', 'spelling', 'missing_character',
  'extra_character', 'character_order', 'voicing', 'long_vowel', 'gemination', 'contracted_sound',
  'trace_coverage', 'trace_similarity', 'reveal', 'skip',
] as const
export type StudyErrorReason = typeof studyErrorReasons[number]
export function isCorrectOutcome(outcome: StudyOutcome) {
  return outcome === 'correct' || outcome === 'acceptable'
}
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
  strictRomaji?: boolean
}
export interface StudyEvent {
  question: StudyQuestion
  outcome: StudyOutcome
  round: number
  answer?: string
  expected?: string
  score?: number
  immediateRetry?: boolean
  reason?: StudyErrorReason
  instanceId: string
}
export interface StudyStats {
  firstCorrect: number
  firstWrong: number
  hints: number
  retryCorrect: number
  reappearanceCorrect?: number
  immediateRetryCorrect?: number
  // New runs replace the completed pair activity in accuracy with its assessed items.
  pairActivities?: number
  pairAssessed?: number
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
  lastErrorReason?: StudyErrorReason | null
}
