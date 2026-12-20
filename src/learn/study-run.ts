import { isCorrectOutcome, type StudyErrorReason, type StudyEvent, type StudyOutcome, type StudyQuestion, type StudySource, type StudyStats } from '../shared/study'
import { pairItem, pairOptions } from '../shared/pairing'
import { gradeChoice } from '../shared/judging'

const minGap = 3
const maxGap = 5
const reappearanceRatio = .2

type ReappearanceCandidate = { question: StudyQuestion; after: number; wrongChoice?: string }
type ReappearanceVariant = (question: StudyQuestion, wrongChoice?: string) => StudyQuestion

export interface StudyRun {
  format: 2
  id: string
  source: StudySource
  queue: StudyQuestion[]
  total: number
  cursor: number
  exercisesCompleted: number
  reappearanceLimit: number
  reappearances: number
  reappearanceCandidates: ReappearanceCandidate[]
  finished: boolean
  supplement?: boolean
  stats: StudyStats
  pendingIds: string[]
  pendingQuestions?: StudyQuestion[]
  activeMs?: number
  hint: boolean
  typed: string
  draftVersion?: number
  inputRetried?: boolean
  inputRetryReason?: StudyErrorReason
  matched: string[]
  pairChoice: string
  pairErrors?: Record<string, number>
  pairUnscored?: string[]
  failedTrace: number
  lastTraceScore?: number
  feedback: StudyEvent | null
}

type LegacyStudyRun = Omit<StudyRun, 'format' | 'total' | 'exercisesCompleted' | 'reappearanceLimit' | 'reappearances' | 'reappearanceCandidates'> & {
  format?: undefined
  round?: number
  transition?: boolean
  nextQueue?: StudyQuestion[]
}
export type SavedStudyRun = StudyRun | LegacyStudyRun

function isOriginalExercise(question: StudyQuestion) {
  return !question.placement && question.kind !== 'word' && question.kind !== 'sentence'
}

function clearedAnswer() {
  return { hint: false, typed: '', draftVersion: undefined, inputRetried: undefined, inputRetryReason: undefined,
    matched: [], pairChoice: '', pairErrors: undefined, pairUnscored: undefined, failedTrace: 0, lastTraceScore: undefined, feedback: null }
}

export function newRun(queue: StudyQuestion[], source: StudySource, { supplement, replay = false }: { supplement?: boolean; replay?: boolean } = {}): StudyRun {
  return {
    format: 2, id: mutationToken(), source, queue: [...queue], total: queue.length, cursor: 0,
    exercisesCompleted: 0, reappearances: 0, reappearanceCandidates: [],
    reappearanceLimit: source === 'lesson' && !replay ? Math.ceil(queue.filter(isOriginalExercise).length * reappearanceRatio) : 0,
    finished: !queue.length, supplement, stats: { firstCorrect: 0, firstWrong: 0, hints: 0, retryCorrect: 0, reappearanceCorrect: 0, revealed: 0, skipped: 0, assessed: 0, pending: 0 },
    pendingIds: [], ...clearedAnswer(),
  }
}

export function restoreStudyRun(saved: SavedStudyRun, replay = false): StudyRun {
  if (saved.format === 2) {
    if (replay && saved.reappearanceLimit) return { ...saved, reappearanceLimit: 0, reappearanceCandidates: [] }
    return saved
  }
  const { format: _format, round = 0, transition, nextQueue = [], ...snapshot } = saved
  const fresh = newRun(snapshot.queue, snapshot.source, { supplement: snapshot.supplement, replay })
  const run: StudyRun = {
    ...fresh, ...snapshot, queue: fresh.queue, cursor: snapshot.cursor ?? 0, pendingIds: [...(snapshot.pendingIds ?? [])],
    pendingQuestions: [...(snapshot.pendingQuestions ?? [])], stats: { ...snapshot.stats },
  }
  if (run.finished || round > 0 || transition) {
    if (!run.finished) {
      // Earlier successful attempts in this retry round have already left its remaining queue.
      const currentSolved = run.feedback ? isCorrectOutcome(run.feedback.outcome) : false
      for (const question of [...run.queue.slice(run.cursor + Number(currentSolved)), ...nextQueue]) {
        markPending(run, question)
      }
    }
    Object.assign(run, clearedAnswer(), { cursor: run.queue.length, finished: true })
    return run
  }
  const completed = run.cursor + Number(Boolean(run.feedback))
  const nonAnswers = run.stats.skipped + run.stats.revealed
  const exercises = run.queue.slice(0, completed).filter(isOriginalExercise)
  run.exercisesCompleted = Math.max(0, exercises.length - nonAnswers)
  for (const question of nextQueue) {
    markPending(run, question)
    const index = exercises.findIndex(item => item.id === question.id)
    if (run.reappearanceLimit && index >= 0 && question.kind !== 'pair') {
      // Existing sessions track skipped/revealed totals only. Subtract them from the gap conservatively.
      const gap = Math.max(0, exercises.length - index - 1 - nonAnswers)
      run.reappearanceCandidates.push({ question, after: run.exercisesCompleted - gap + minGap })
    }
  }
  return run
}

export function mutationToken() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2)
}

export function shuffled<T>(items: T[], random = Math.random) {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

export function nextQuestion(run: StudyRun, random = Math.random, variant?: ReappearanceVariant) {
  if (run.finished || !run.feedback) return
  if (!isLastQuestion(run) && run.feedback.question.placement !== 'reappearance' && run.reappearances < run.reappearanceLimit) {
    // Earlier mistakes have earlier deadlines. Take the first eligible one and keep an original question between appearances.
    run.reappearanceCandidates = run.reappearanceCandidates.filter(item =>
      item.question.kind !== 'pair' && run.exercisesCompleted - item.after <= maxGap - minGap)
    const index = run.reappearanceCandidates.findIndex(item => run.exercisesCompleted >= item.after)
    if (index >= 0) {
      const [candidate] = run.reappearanceCandidates.splice(index, 1)
      const question = variant?.(candidate.question, candidate.wrongChoice) ?? candidate.question
      run.queue.splice(run.cursor + 1, 0, { ...shuffleQuestion(question, random), placement: 'reappearance' })
      run.reappearances++
    }
  }
  run.cursor++
  Object.assign(run, clearedAnswer())
  if (run.cursor < run.queue.length) return
  run.finished = true
  run.reappearanceCandidates = []
}

export function isLastQuestion(run: StudyRun) {
  return run.cursor === run.queue.length - 1
}

export function progress(run: StudyRun) {
  const isReappearance = run.queue[run.cursor]?.placement === 'reappearance'
  // The cursor already passed the preceding original, but it has yet to pass the current extra appearance.
  return { value: run.cursor - run.reappearances + Number(isReappearance), max: run.total }
}

export function shuffleQuestion(question: StudyQuestion, random = Math.random): StudyQuestion {
  if (question.kind === 'pair' && question.keys) {
    return {
      ...question,
      keys: reordered(question.keys, random),
      options: reordered(pairOptions(question), random),
    }
  }
  const options = question.options && reordered(question.options, random)
  return { ...question, ...(options && { options }) }
}

function reordered(items: string[], random: () => number) {
  const result = shuffled(items, random)
  if (result.length > 1 && result.every((item, index) => item === items[index])) result.push(result.shift()!)
  return result
}

function markPending(run: StudyRun, question: StudyQuestion) {
  if (run.pendingIds.includes(question.id)) return
  run.pendingIds.push(question.id)
  ;(run.pendingQuestions ??= []).push(question)
  run.stats.pending = run.pendingIds.length
}

function clearPending(run: StudyRun, question: StudyQuestion) {
  run.pendingIds = run.pendingIds.filter(id => id !== question.id)
  run.pendingQuestions = run.pendingQuestions?.filter(item => item.id !== question.id)
  run.stats.pending = run.pendingIds.length
}

export function recordOutcome(run: StudyRun, outcome: StudyOutcome, details: Pick<StudyEvent, 'answer' | 'expected' | 'score' | 'reason'> = {}): StudyEvent {
  const question = run.queue[run.cursor]
  const round = Number(question.placement === 'reappearance')
  const countInResult = question.placement !== 'warmup'
  const stats = run.stats
  const retried = question.kind === 'trace' ? run.failedTrace > 0 : question.kind === 'input' && Boolean(run.inputRetried)
  const event: StudyEvent = {
    question, outcome, round, instanceId: [round, run.cursor].join('-'),
    ...(retried ? { immediateRetry: true } : {}),
    ...(outcome === 'revealed' ? { reason: 'reveal' as const } : outcome === 'skipped' ? { reason: 'skip' as const } : {}),
    ...details,
  }
  if (outcome === 'hint') {
    run.hint = true
    if (countInResult) stats.hints++
    return event
  }
  if (outcome === 'retry_available') {
    if (question.kind === 'trace') {
      run.failedTrace = 1
      run.lastTraceScore = details.score
    } else if (question.kind === 'input') {
      run.inputRetried = true
      run.inputRetryReason = details.reason
    }
    return event
  }
  if (outcome === 'trace_failed') {
    run.failedTrace++
    run.lastTraceScore = details.score
    if (run.failedTrace === 1) {
      if (countInResult) markPending(run, question)
      return event
    }
  }
  if (countInResult && outcome !== 'introduced') {
    const abandoned = outcome === 'revealed' || outcome === 'skipped'
    const wrong = outcome === 'incorrect' || outcome === 'hint_incorrect' || outcome === 'trace_failed'
    const correct = isCorrectOutcome(outcome)
    if (!round) {
      stats.assessed++
      if (!abandoned) run.exercisesCompleted++
      if (question.kind === 'pair') stats.pairActivities = (stats.pairActivities ?? 0) + 1
      else {
        if (correct && !retried) stats.firstCorrect++
        if (wrong || retried) stats.firstWrong++
      }
    }
    if (correct) {
      if (round || retried) stats.retryCorrect++
      if (retried) stats.immediateRetryCorrect = (stats.immediateRetryCorrect ?? 0) + 1
      if (round) stats.reappearanceCorrect = (stats.reappearanceCorrect ?? 0) + 1
      clearPending(run, question)
    } else {
      markPending(run, question)
      if (abandoned) stats[outcome]++
    }
    if (question.kind !== 'pair' && !round && !abandoned && (wrong || outcome === 'hint_correct') && run.reappearances < run.reappearanceLimit
      && !run.reappearanceCandidates.some(item => item.question.id === question.id)
      && !run.queue.some(item => item.placement === 'reappearance' && item.id === question.id)) {
      run.reappearanceCandidates.push({ question, after: run.exercisesCompleted + minGap, wrongChoice: details.answer })
    }
  }
  run.feedback = event
  return event
}

function pairStats(run: StudyRun) {
  return run.stats.pairs ??= { total: 0, firstCorrect: 0, firstWrong: 0, retryCorrect: 0 }
}

function beginPairScoring(run: StudyRun) {
  if (run.pairErrors) return
  run.pairErrors = {}
  // Older checkpoints saved matches without an individual first result.
  if (run.matched.length) run.pairUnscored = [...run.matched]
}

function pairEvent(run: StudyRun, question: StudyQuestion, key: string, outcome: StudyOutcome, expected: string, answer?: string): StudyEvent {
  const round = Number(question.placement === 'reappearance')
  const errors = run.pairErrors?.[key] ?? 0
  return {
    question: pairItem(question, key), outcome, expected, answer, round,
    instanceId: [round, run.cursor, 'pair', question.keys!.indexOf(key), errors].join('-'),
    immediateRetry: errors > 0,
    ...(outcome === 'revealed' ? { reason: 'reveal' } : outcome === 'skipped' ? { reason: 'skip' } : {}),
  }
}

export function recordPair(run: StudyRun, selected: string, reading: (key: string) => string): StudyEvent | undefined {
  const question = run.queue[run.cursor]
  const key = run.pairChoice
  if (run.finished || run.feedback || question?.kind !== 'pair' || !question.keys?.includes(key) ||
    !pairOptions(question).includes(selected) || run.matched.includes(key) || run.matched.includes(selected)) return

  beginPairScoring(run)
  const result = gradeChoice('pair', selected, key)
  const right = result.outcome === 'correct'
  const event = pairEvent(run, question, key, right ? (run.hint ? 'hint_correct' : 'correct') : (run.hint ? 'hint_incorrect' : 'incorrect'),
    reading(key), reading(selected))
  event.reason = result.reason
  run.pairChoice = ''
  if (question.placement !== 'warmup' && !event.round) {
    const stats = pairStats(run)
    if (!event.immediateRetry) {
      stats.total++
      if (!right) stats.firstWrong++
      else if (!run.hint) stats.firstCorrect++
    } else if (right && !run.hint) stats.retryCorrect++
  }
  if (!right) {
    const errors = run.pairErrors!
    errors[key] = (errors[key] ?? 0) + 1
    if (question.placement !== 'warmup') markPending(run, event.question)
    return event
  }
  run.matched.push(key)
  if (run.matched.length === question.keys.length) {
    // The activity advances once. The individual matches supply the accuracy evidence.
    recordOutcome(run, run.hint ? 'hint_correct' : 'correct')
    if (!event.round && question.placement !== 'warmup') finishPairScoring(run, question)
    clearPending(run, question)
  }
  return event
}

export function abandonPairs(run: StudyRun, outcome: 'skipped' | 'revealed', reading: (key: string) => string) {
  const question = run.queue[run.cursor]
  beginPairScoring(run)
  const remaining = (question.keys ?? []).filter(key => !run.matched.includes(key))
  const events = remaining.map(key => pairEvent(run, question, key, outcome, reading(key)))
  if (question.placement !== 'warmup' && question.placement !== 'reappearance') {
    pairStats(run).total += events.filter(event => !event.immediateRetry).length
  }
  recordOutcome(run, outcome)
  run.pairChoice = ''
  if (question.placement !== 'warmup') {
    clearPending(run, question)
    for (const event of events) markPending(run, event.question)
    if (question.placement !== 'reappearance') finishPairScoring(run, question)
  }
  return events
}

function finishPairScoring(run: StudyRun, question: StudyQuestion) {
  const stats = run.stats
  const errors = run.pairErrors ?? {}
  const unscored = run.pairUnscored ?? []
  stats.pairAssessed = (stats.pairAssessed ?? 0) + (question.keys?.length ?? 0) - unscored.length
  stats.firstWrong += Object.keys(errors).length
  if (!run.hint) stats.firstCorrect += run.matched.filter(key => !errors[key] && !unscored.includes(key)).length
}

export function assessedItems(stats: StudyStats) {
  return stats.assessed - (stats.pairActivities ?? 0) + (stats.pairAssessed ?? 0)
}
