import type { StudyEvent, StudyOutcome, StudyQuestion, StudySource, StudyStats } from '../shared/study'

const minGap = 3
const maxGap = 5
const reappearanceRatio = .2

type ReappearanceCandidate = { question: StudyQuestion; after: number }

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
  matched: string[]
  pairChoice: string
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
  return { hint: false, typed: '', matched: [], pairChoice: '', failedTrace: 0, lastTraceScore: undefined, feedback: null }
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
      const currentSolved = run.feedback?.outcome === 'correct'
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
    if (run.reappearanceLimit && index >= 0) {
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

export function nextQuestion(run: StudyRun, random = Math.random) {
  if (run.finished || !run.feedback) return
  if (!isLastQuestion(run) && run.feedback.question.placement !== 'reappearance' && run.reappearances < run.reappearanceLimit) {
    // Earlier mistakes have earlier deadlines. Take the first eligible one and keep an original question between appearances.
    run.reappearanceCandidates = run.reappearanceCandidates.filter(item => run.exercisesCompleted - item.after <= maxGap - minGap)
    const index = run.reappearanceCandidates.findIndex(item => run.exercisesCompleted >= item.after)
    if (index >= 0) {
      const [candidate] = run.reappearanceCandidates.splice(index, 1)
      run.queue.splice(run.cursor + 1, 0, { ...shuffleQuestion(candidate.question, random), placement: 'reappearance' })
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
      options: reordered(question.options ?? [...question.keys].reverse(), random),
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

export function recordOutcome(run: StudyRun, outcome: StudyOutcome, details: Pick<StudyEvent, 'answer' | 'expected' | 'score'> = {}): StudyEvent {
  const question = run.queue[run.cursor]
  const round = Number(question.placement === 'reappearance')
  const countInResult = question.placement !== 'warmup'
  const stats = run.stats
  const event: StudyEvent = {
    question, outcome, round, instanceId: [round, run.cursor].join('-'),
    ...(question.kind === 'trace' && run.failedTrace > 0 ? { immediateRetry: true } : {}),
    ...details,
  }
  if (outcome === 'hint') {
    run.hint = true
    if (countInResult) stats.hints++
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
    if (!round) {
      stats.assessed++
      if (!abandoned) run.exercisesCompleted++
      if (outcome === 'correct' && !run.failedTrace) stats.firstCorrect++
      if (wrong || run.failedTrace) stats.firstWrong++
    }
    if (outcome === 'correct') {
      if (round || run.failedTrace) stats.retryCorrect++
      if (round) stats.reappearanceCorrect = (stats.reappearanceCorrect ?? 0) + 1
      clearPending(run, question)
    } else {
      markPending(run, question)
      if (abandoned) stats[outcome]++
    }
    if (!round && !abandoned && (wrong || outcome === 'hint_correct') && run.reappearances < run.reappearanceLimit
      && !run.reappearanceCandidates.some(item => item.question.id === question.id)
      && !run.queue.some(item => item.placement === 'reappearance' && item.id === question.id)) {
      run.reappearanceCandidates.push({ question, after: run.exercisesCompleted + minGap })
    }
  }
  run.feedback = event
  return event
}
