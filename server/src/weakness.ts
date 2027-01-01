import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { stableId, type Course } from '../../src/shared/course.js'
import { hasStandalonePronunciation } from '../../src/shared/pronunciation.js'
import { knowledgeBeforeLesson, reviewContentMatches, validReviewQuestion, validWarmupQuestion } from '../../src/shared/review.js'
import type { StudyEvent, StudyQuestion } from '../../src/shared/study.js'
import { requireUser } from './auth.js'
import { getCourse } from './course.js'
import type { AppDb } from './db.js'

export type WeaknessEvidence = Pick<StudyEvent, 'question' | 'round' | 'outcome' | 'answer' | 'immediateRetry'> & {
  day: string; attemptId?: string; instanceId?: string
}

type Context = {
  course: (question: StudyQuestion) => Course | undefined
  known: (stageId: string) => ReadonlySet<string>
  today: string
  random?: () => number
  warmup?: { slots: number; previousLessonId: string }
}

type Candidate = {
  question: StudyQuestion
  history: number
  recent: number
  days: number
  scarcity: number
  confusion: Map<string, number>
  previousMistake: boolean
  recentReview: boolean
}

const dayMs = 86_400_000
const influence: Partial<Record<StudyEvent['outcome'], number>> = {
  correct: 0, acceptable: 0, retry_available: .3, incorrect: 1, hint: .65, hint_correct: .65, hint_incorrect: 1,
  revealed: 1, skipped: .5, trace_failed: 1,
}

const wrong = (item: WeaknessEvidence) => item.outcome === 'incorrect' || item.outcome === 'hint_incorrect' || item.outcome === 'trace_failed'

function attemptWeights(ordered: WeaknessEvidence[]) {
  const attempts = new Map<string, WeaknessEvidence[]>()
  for (const [index, item] of ordered.entries()) {
    // Pair event IDs end in an attempt number. Group all activity events for this target together.
    const instance = item.question.kind === 'pair' && item.question.target ? item.instanceId?.replace(/-\d+$/, '') : item.instanceId
    const key = item.attemptId && instance ? JSON.stringify([item.attemptId, instance]) : String(index)
    const events = attempts.get(key) ?? []
    events.push(item)
    attempts.set(key, events)
  }
  const weights = new Map<string, number>()
  for (const events of attempts.values()) {
    const first = events.filter(item => !item.immediateRetry).at(-1)
    const latest = events[0]
    const failures = events.filter(wrong).length
    const soft = events.find(item => item.outcome === 'retry_available')
    const corrected = events.some(item => item.immediateRetry && influence[item.outcome] === 0)
    let weight = events.reduce((maximum, item) => Math.max(maximum, influence[item.outcome]!), 0)
    if (latest.round) {
      if (!failures) continue
      weight = 1.5
    } else if (corrected && latest.question.kind === 'pair' && failures) {
      weight = .5
    } else if (soft && corrected) {
      weight = soft.question.kind === 'input' ? .2 : .3
    } else if (failures > 1 || (soft && failures)) {
      weight = 1.2
    } else if (!first && !failures) {
      continue
    }
    const day = first?.day ?? latest.day
    weights.set(day, Math.max(weight, weights.get(day) ?? 0))
  }
  return [...weights].sort(([a], [b]) => b.localeCompare(a)).map(([, weight]) => weight)
}

function difficulty(candidate: Candidate) {
  return .4 * candidate.history + .3 * candidate.recent + .2 * Math.min(1, candidate.days / 30) + .1 * candidate.scarcity
}

function adaptChoices(candidate: Candidate, context: Context, random: () => number) {
  const question = candidate.question
  if (!question.options || !question.target) return question
  const options = [...question.options]
  if (question.kind === 'listen' || question.kind === 'read') {
    const course = context.course(question)!
    const known = context.known(question.stageId)
    const weakest = [...candidate.confusion].sort((a, b) => b[1] - a[1]).find(([key]) =>
      key !== question.target && known.has(key) && course.kana[key] && hasStandalonePronunciation(course.kana[key][0])
      && !options.some(option => option !== key && course.kana[option][1] === course.kana[key][1]))
    if (weakest && !options.includes(weakest[0])) {
      const replace = options.findIndex(key => key !== question.target)
      if (replace !== -1) options[replace] = weakest[0]
    }
  }
  for (let i = options.length - 1; i > 0; i--) {
    const swap = Math.floor(random() * (i + 1))
    ;[options[i], options[swap]] = [options[swap], options[i]]
  }
  return { ...question, options }
}

export function selectWeakness(evidence: readonly WeaknessEvidence[], context: Context): StudyQuestion[] {
  const random = context.random ?? Math.random
  const warmup = context.warmup
  const groups = new Map<string, WeaknessEvidence[]>()
  const pairConfusions = new Map<string, Map<string, Set<string>>>()
  for (const item of evidence) {
    if (influence[item.outcome] === undefined || item.question.kind === 'word' || item.question.kind === 'sentence') continue
    const { stageId, kind, knowledgeIds, target, word, key } = item.question
    const focus = word ? 'word/' + word : kind === 'input' ? 'word/' + key : target ?? key ?? [...knowledgeIds].sort().join(',')
    const group = JSON.stringify([stageId, kind, focus])
    const current = groups.get(group)
    if (current) current.push(item)
    else groups.set(group, [item])
    if (kind === 'pair' && item.answer && ['incorrect', 'hint_incorrect'].includes(item.outcome)) {
      const [legacyGlyph, legacyWrong] = item.answer.split('→')
      const glyph = target ?? legacyGlyph
      const course = target ? context.course(item.question) : undefined
      const wrong = target ? item.question.options?.find(key => key !== target && course?.kana[key]?.[1] === item.answer) : legacyWrong
      if (wrong && glyph !== wrong && item.question.keys?.includes(glyph) &&
        (target ? item.question.options?.includes(wrong) : item.question.keys.includes(wrong))) {
        const key = stageId + '/' + glyph
        const contrasts = pairConfusions.get(key) ?? new Map<string, Set<string>>()
        const days = contrasts.get(wrong) ?? new Set<string>()
        days.add(item.day)
        contrasts.set(wrong, days)
        pairConfusions.set(key, contrasts)
      }
    }
  }

  const candidates: Candidate[] = []
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => b.day.localeCompare(a.day))
    const selected = ordered.find(({ question }) => {
      const course = context.course(question)
      return course && validReviewQuestion(question, course, context.known(question.stageId))
    })
    if (!selected) continue

    const confusion = new Map<string, number>()
    const confusionDays = new Set<string>()
    for (const item of ordered) {
      if (item.answer && ['incorrect', 'hint_incorrect'].includes(item.outcome)) {
        const key = item.answer
        const observed = JSON.stringify([item.day, key])
        if (confusionDays.has(observed)) continue
        confusionDays.add(observed)
        confusion.set(key, (confusion.get(key) ?? 0) + 1)
      }
    }
    const { stageId, target } = selected.question
    if (target) for (const [key, days] of pairConfusions.get(stageId + '/' + target) ?? []) {
      confusion.set(key, (confusion.get(key) ?? 0) + days.size)
    }
    // An activity contributes one weighted outcome. Each skill/day uses the highest activity weight.
    const firstResults = attemptWeights(ordered)
    const history = (firstResults.reduce((sum, value) => sum + value, 0) + .75) / (firstResults.length + 3)
    const recent = (firstResults.slice(0, 3).reduce((sum, value) => sum + value, 0) + .25) / (Math.min(3, firstResults.length) + 1)
    const days = Math.max(0, (Date.parse(context.today) - Date.parse(ordered[0].day)) / dayMs)
    const recentMistakes = warmup ? ordered.filter(item =>
      influence[item.outcome]! > 0 && (Date.parse(context.today) - Date.parse(item.day)) / dayMs <= 3) : []
    const previousMistake = recentMistakes.some(item => item.question.lessonId === warmup?.previousLessonId)
    const recentReview = recentMistakes.some(item => item.outcome === 'revealed' || item.outcome === 'skipped')
    candidates.push({ question: selected.question, history, recent, days, scarcity: 1 / (1 + firstResults.length),
      confusion, previousMistake, recentReview })
  }

  const result: StudyQuestion[] = []
  const used = new Set<string>()
  function draw(amount: number, predicate: (candidate: Candidate) => boolean, weight: (candidate: Candidate) => number) {
    for (let i = 0; i < amount; i++) {
      const pool = candidates.filter(candidate => !used.has(candidate.question.id) && predicate(candidate))
      if (!pool.length) return
      let ticket = random() * pool.reduce((sum, candidate) => sum + weight(candidate), 0)
      const picked = pool.find(candidate => (ticket -= weight(candidate)) < 0) ?? pool[pool.length - 1]
      used.add(picked.question.id)
      const { placement: _, ...question } = adaptChoices(picked, context, random)
      result.push(warmup ? { ...question, placement: 'warmup' } : question)
    }
  }
  if (warmup) {
    draw(warmup.slots, candidate => candidate.previousMistake, difficulty)
    draw(warmup.slots - result.length, candidate =>
      candidate.recentReview || candidate.history >= .3 || candidate.recent >= .4 || candidate.days >= 7, difficulty)
  } else {
    draw(6, candidate => candidate.history >= .3, difficulty)
    draw(2, candidate => candidate.recent >= .4, difficulty)
    draw(2, candidate => candidate.history < .3 && candidate.days >= 7, candidate => 1 + Math.min(candidate.days, 90) / 30)
    draw(10 - result.length, () => true, difficulty)
  }
  return result
}

export function selectWarmup(evidence: readonly WeaknessEvidence[], context: Context, stageId: string, course: Course, lessonId: string, slots: number) {
  const index = course.lessons.findIndex(lesson => lesson.id === lessonId)
  if (index <= 0) return []
  const earlier = new Set(course.lessons.slice(0, index).map(lesson => lesson.id))
  const known = knowledgeBeforeLesson(course, lessonId, context.known(stageId))
  function pin(question: StudyQuestion) {
    if (question.stageId !== stageId || !earlier.has(question.lessonId) || question.version > course.version) return null
    if (question.version !== course.version) {
      const historical = context.course(question)
      if (!historical || !reviewContentMatches(question, historical, course)) return null
      question = { ...question, version: course.version }
    }
    return validWarmupQuestion(question, course, known) ? question : null
  }
  const checked = new Map<StudyQuestion, StudyQuestion | null>()
  const eligible: WeaknessEvidence[] = []
  for (const item of evidence) {
    let pinned = checked.get(item.question)
    if (pinned === undefined) {
      pinned = pin(item.question)
      checked.set(item.question, pinned)
    }
    if (pinned) eligible.push(pinned === item.question ? item : { ...item, question: pinned })
  }
  return selectWeakness(eligible, {
    ...context, known: () => known, course: () => course,
    warmup: { slots: Math.min(slots, 3), previousLessonId: course.lessons[index - 1].id },
  })
}

function weaknessData(store: AppDb, userId: number, today: string, stageId?: string) {
  type Row = Omit<WeaknessEvidence, 'question' | 'immediateRetry'> & { question: string; immediateRetry: number | null }
  const rows = store.sqlite.prepare(`
    SELECT question, outcome, round, answer, day, immediate_retry AS immediateRetry,
      attempt_id AS attemptId, instance_id AS instanceId FROM study_attempt_events
    WHERE user_id = ? AND outcome <> 'introduced' ${stageId ? 'AND stage_id = ?' : ''}
    ORDER BY id DESC
  `).all(userId, ...(stageId ? [stageId] : [])) as Row[]
  const knownByStage = new Map<string, Set<string>>()
  const knowledge = store.sqlite.prepare('SELECT stage_id, knowledge_id FROM user_knowledge WHERE user_id = ?').all(userId) as { stage_id: string; knowledge_id: string }[]
  for (const { stage_id, knowledge_id } of knowledge) {
    const keys = knownByStage.get(stage_id) ?? new Set<string>()
    keys.add(knowledge_id)
    knownByStage.set(stage_id, keys)
  }
  const courses = new Map<string, Course | undefined>()
  const context: Context = {
    today,
    known: stage => knownByStage.get(stage) ?? new Set<string>(),
    course: question => {
      const key = question.stageId + '/' + question.version
      if (!courses.has(key)) courses.set(key, getCourse(store, question.stageId, question.version))
      return courses.get(key)
    },
  }
  // Share only identical snapshots within this request. The same ID may have different choices or versions.
  const snapshots = new Map<string, StudyQuestion>()
  const evidence = rows.map(row => {
    let question = snapshots.get(row.question)
    if (!question) {
      question = JSON.parse(row.question) as StudyQuestion
      snapshots.set(row.question, question)
    }
    return { ...row, question, immediateRetry: Boolean(row.immediateRetry) }
  })
  return { evidence, context }
}

const warmupQuery = z.object({
  stageId: stableId, lessonId: stableId,
  version: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(2_147_483_647)),
  slots: z.enum(['1', '2', '3']).transform(Number),
})

export function registerWeakness(app: FastifyInstance, store: AppDb, today: () => string) {
  const authenticated = { preHandler: requireUser }
  app.get<{ Querystring: { stageId?: string } }>('/api/study/weakness', authenticated, async (request, reply) => {
    const stageId = request.query.stageId
    if (stageId !== undefined && !stableId.safeParse(stageId).success) return reply.code(400).send({ error: 'invalid_stage' })
    const { evidence, context } = weaknessData(store, request.user!.id, today(), stageId)
    return { questions: selectWeakness(evidence, context) }
  })
  app.get('/api/study/warmup', authenticated, async (request, reply) => {
    const input = warmupQuery.safeParse(request.query)
    if (!input.success) return reply.code(400).send({ error: 'invalid_warmup_query' })
    const { stageId, lessonId, version, slots } = input.data
    const course = getCourse(store, stageId, version)
    if (!course?.lessons.some(lesson => lesson.id === lessonId)) return reply.code(404).send({ error: 'lesson_not_found' })
    if (course.lessons[0].id === lessonId) return { questions: [] }
    const { evidence, context } = weaknessData(store, request.user!.id, today(), stageId)
    return { questions: selectWarmup(evidence, context, stageId, course, lessonId, slots) }
  })
}
