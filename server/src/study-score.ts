import { isCorrectOutcome, type StudyOutcome, type StudyQuestion, type StudyStats } from '../../src/shared/study.js'
import type { AppDb } from './db.js'

export class InvalidStudyScore extends Error {}

type LessonSnapshot = {
  id: string
  queue: StudyQuestion[]
  stats: StudyStats
  format?: 2
  cursor?: number
  total?: number
  exercisesCompleted?: number
  reappearances?: number
  round?: number
  transition?: boolean
}

type ResultRow = { outcome: StudyOutcome; retried: number | null; pairItem: number; instance: string; round: number }

function lessonResults(sqlite: AppDb['sqlite'], user: number, scope: string, attempt: string, legacyPairItems: number) {
  const rows = sqlite.prepare(`SELECT outcome, immediate_retry AS retried, instance_id AS instance, round,
      kind='pair' AND json_extract(question,'$.target') IS NOT NULL AS pairItem
    FROM study_attempt_events WHERE user_id=? AND scope=? AND attempt_id=?
      AND source IN ('lesson','supplement') AND kind NOT IN ('word','sentence')
      AND outcome NOT IN ('hint','introduced') ORDER BY id`).iterate(user, scope, attempt) as Iterable<ResultRow>
  const retries = new Set<string>()
  const pairActivities = new Set<string>()
  const legacyGroups = new Map<string, { correct: boolean; wrong: boolean }>()
  const pairs = { total: 0, firstCorrect: 0, firstWrong: 0, retryCorrect: 0 }
  let items = 0, firstCorrect = 0, firstWrong = 0, assisted = 0
  let retryCorrect = 0, immediateRetryCorrect = 0, reappearanceCorrect = 0, reappearances = 0
  for (const { outcome, retried: retryFlag, pairItem, instance, round } of rows) {
    // Older trace attempts had no immediate_retry flag. The two events share an instance.
    const retried = retryFlag || retries.has(instance)
    if (outcome === 'retry_available' || (outcome === 'trace_failed' && !retried)) {
      retries.add(instance)
      continue
    }
    const correct = isCorrectOutcome(outcome)
    const wrong = outcome === 'incorrect' || outcome === 'hint_incorrect' || outcome === 'trace_failed'
    if (!pairItem && correct && (round || retried)) {
      retryCorrect++
      if (round) reappearanceCorrect++
      if (retried) immediateRetryCorrect++
    }
    if (round) {
      reappearances++
      continue
    }
    if (pairItem) {
      // Each item has its own attempts, but all share the same round and queue position.
      if (retried) {
        if (correct) pairs.retryCorrect++
        continue
      }
      const group = instance.split('-pair-')[0]
      pairs.total++
      if (correct) pairs.firstCorrect++
      if (wrong) pairs.firstWrong++
      // The first pair-aware release recorded each match but scored a completed group just once.
      if (pairs.total <= legacyPairItems) {
        const previous = legacyGroups.get(group)
        legacyGroups.set(group, { correct: correct && (previous?.correct ?? true), wrong: wrong || !!previous?.wrong })
        continue
      }
      pairActivities.add(group)
    } else if (outcome === 'hint_correct') assisted++
    items++
    if (correct && !retried) firstCorrect++
    // Input and trace retries have only one terminal event, even if the retry succeeds.
    if (wrong || retried) firstWrong++
  }
  for (const [group, result] of legacyGroups) {
    if (pairActivities.has(group)) throw new InvalidStudyScore()
    items++
    if (result.correct) firstCorrect++
    if (result.wrong) firstWrong++
  }
  return { items, firstCorrect, firstWrong, assisted, pairs, pairActivities: pairActivities.size,
    retryCorrect, immediateRetryCorrect, reappearanceCorrect, reappearances }
}

export function checkedLessonScore(
  sqlite: AppDb['sqlite'], user: number, scope: string, next: LessonSnapshot, saved: LessonSnapshot | null,
) {
  const { firstCorrect, firstWrong, assessed, pairActivities = 0, pairAssessed = 0, pairs, legacyAssisted = 0 } = next.stats
  const items = assessed - pairActivities + pairAssessed
  const original = next.queue.filter(item => !item.placement && item.kind !== 'word' && item.kind !== 'sentence')
  const pairQueue = original.filter(item => item.kind === 'pair')
  const reappearances = next.queue.filter(item => item.placement === 'reappearance').length
  const legacyPairItems = (pairs?.total ?? pairAssessed) - pairAssessed
  const savedLegacyItems = (saved?.stats.pairs?.total ?? 0) - (saved?.stats.pairAssessed ?? 0)
  if (next.format === 2 && (next.cursor !== next.queue.length ||
    (next.exercisesCompleted !== undefined && next.exercisesCompleted > original.length) ||
    (next.total !== undefined && next.total !== next.queue.length - reappearances) ||
    (saved && saved.stats.legacyAssisted !== next.stats.legacyAssisted) ||
    (next.reappearances !== undefined && next.reappearances !== reappearances))) throw new InvalidStudyScore()

  if (pairActivities > assessed || pairAssessed < pairActivities || (!pairActivities && pairAssessed) ||
    firstCorrect + firstWrong + legacyAssisted > items ||
    legacyPairItems < 0 || legacyPairItems > Math.max(0, savedLegacyItems) ||
    (pairs && (pairs.firstCorrect + pairs.firstWrong > pairs.total || pairs.retryCorrect > pairs.firstWrong))) {
    throw new InvalidStudyScore()
  }

  // Legacy retry rounds retained only the remaining questions. Their original totals are already on disk.
  const legacyRound = saved && !saved.format && (saved.round || saved.transition)
  if (legacyRound && (next.format === 2 || saved.stats.assessed > original.length)) {
    for (const key of ['assessed', 'firstCorrect', 'firstWrong', 'pairActivities', 'pairAssessed', 'legacyAssisted'] as const) {
      if (next.stats[key] !== saved.stats[key]) throw new InvalidStudyScore()
    }
  } else {
    const pairLimit = pairQueue.reduce((total, item) => total + (item.keys?.length ?? 1), 0)
    if (assessed > original.length || pairActivities > pairQueue.length || pairAssessed + legacyPairItems > pairLimit ||
      items > original.length - pairQueue.length + pairLimit ||
      (next.format === 2 && next.stats.legacyAssisted === undefined && assessed !== original.length)) {
      throw new InvalidStudyScore()
    }
  }

  const evidence = lessonResults(sqlite, user, scope, next.id, legacyPairItems)
  const assisted = evidence.assisted + legacyAssisted
  if (firstCorrect + assisted > items) throw new InvalidStudyScore()
  if (next.format === 2) {
    // Old checkpoints can predate event storage. Only the missing portion may rely on a saved aggregate.
    const missing = items - evidence.items
    const unrecordedCorrect = firstCorrect - evidence.firstCorrect
    const unrecordedWrong = firstWrong - evidence.firstWrong
    if (unrecordedCorrect < 0 || unrecordedWrong < 0 || unrecordedCorrect + unrecordedWrong + legacyAssisted > missing ||
      (missing && next.stats.legacyAssisted === undefined && missing > (saved?.stats.assessed ?? 0)) ||
      evidence.pairActivities !== pairActivities || evidence.pairs.total !== pairAssessed + legacyPairItems ||
      (pairs && (pairs.firstCorrect !== evidence.pairs.firstCorrect || pairs.firstWrong !== evidence.pairs.firstWrong ||
        pairs.retryCorrect !== evidence.pairs.retryCorrect))) throw new InvalidStudyScore()
    const { retryCorrect, immediateRetryCorrect, reappearanceCorrect } = next.stats
    if (!missing && !legacyRound && evidence.reappearances === reappearances &&
      (retryCorrect !== evidence.retryCorrect ||
        (immediateRetryCorrect !== undefined && immediateRetryCorrect !== evidence.immediateRetryCorrect) ||
        (reappearanceCorrect !== undefined && reappearanceCorrect !== evidence.reappearanceCorrect))) throw new InvalidStudyScore()
  }
  return { firstCorrect, assisted }
}
