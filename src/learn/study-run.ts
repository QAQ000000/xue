import type { StudyEvent, StudyOutcome, StudyQuestion, StudySource, StudyStats } from '../shared/study'

export interface StudyRun {
  id: string
  source: StudySource
  queue: StudyQuestion[]
  nextQueue: StudyQuestion[]
  cursor: number
  round: number
  transition: boolean
  finished: boolean
  supplement?: boolean
  stats: StudyStats
  pendingIds: string[]
  pendingQuestions?: StudyQuestion[]
  activeMs?: number
  hint: boolean
  typed: string
  matched: string[]
  pairChoice: string
  failedTrace: number
  lastTraceScore?: number
  feedback: StudyEvent | null
}

export function newRun(queue: StudyQuestion[], source: StudySource, supplement?: boolean): StudyRun {
  return {
    id: mutationToken(),
    source, queue, nextQueue: [], cursor: 0, round: 0, transition: false,
    finished: false, supplement, stats: { firstCorrect: 0, firstWrong: 0, hints: 0, retryCorrect: 0, revealed: 0, skipped: 0, assessed: 0, pending: 0 },
    pendingIds: [], hint: false, typed: '', matched: [], pairChoice: '', failedTrace: 0, feedback: null,
  }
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

export function nextQuestion(run: StudyRun, random = Math.random) {
  if (run.finished || !run.feedback && !run.transition) return
  if (run.transition) {
    run.transition = false
    return
  }
  run.cursor++
  Object.assign(run, { hint: false, typed: '', matched: [], pairChoice: '', failedTrace: 0, lastTraceScore: undefined, feedback: null })
  if (run.cursor < run.queue.length) return
  if (!run.nextQueue.length) {
    run.finished = true
    return
  }
  run.round++
  run.queue = run.nextQueue.map(question => shuffleQuestion(question, random))
  run.nextQueue = []
  run.cursor = 0
  run.transition = true
}

export function shuffleQuestion(question: StudyQuestion, random = Math.random): StudyQuestion {
  const options = question.options && shuffled(question.options, random)
  if (options?.length && options.every((option, index) => option === question.options?.[index])) {
    options.push(options.shift()!)
  }
  if (question.kind === 'pair' && question.keys) {
    return { ...question, keys: shuffled(question.keys, random), options: shuffled(question.options ?? question.keys, random) }
  }
  return { ...question, ...(options && { options }) }
}

export function recordOutcome(run: StudyRun, outcome: StudyOutcome, details: Pick<StudyEvent, 'answer' | 'expected' | 'score'> = {}): StudyEvent {
  const question = run.queue[run.cursor]
  const event: StudyEvent = {
    question, outcome, round: run.round, instanceId: [run.round, run.cursor].join('-'),
    ...(question.kind === 'trace' && run.failedTrace > 0 ? { immediateRetry: true } : {}),
    ...details,
  }
  const stats = run.stats
  if (outcome === 'hint') {
    run.hint = true
    stats.hints++
    return event
  }
  if (outcome === 'trace_failed') {
    run.failedTrace++
    run.lastTraceScore = details.score
    if (run.failedTrace === 1) return event
  }
  if (outcome !== 'introduced' && !run.round) {
    stats.assessed++
    if (outcome === 'correct' && !run.failedTrace) stats.firstCorrect++
    if (outcome === 'incorrect' || outcome === 'hint_incorrect' || run.failedTrace) stats.firstWrong++
  }
  if ((run.round || run.failedTrace) && outcome === 'correct') stats.retryCorrect++
  if (outcome === 'revealed' || outcome === 'skipped') {
    stats[outcome]++
    if (!run.pendingIds.includes(question.id)) {
      run.pendingIds.push(question.id)
      ;(run.pendingQuestions ??= []).push(question)
    }
    stats.pending = run.pendingIds.length
  }
  if (['incorrect', 'hint_correct', 'hint_incorrect', 'trace_failed'].includes(outcome)
      && !run.nextQueue.some(item => item.id === question.id)) run.nextQueue.push(question)
  run.feedback = event
  return event
}
