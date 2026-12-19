import type { FastifyInstance } from 'fastify'
import { stableId, type Course } from '../../src/shared/course.js'
import { hasStandalonePronunciation } from '../../src/shared/pronunciation.js'
import type { StudyEvent, StudyQuestion } from '../../src/shared/study.js'
import { requireUser } from './auth.js'
import { getCourse } from './course.js'
import type { AppDb } from './db.js'

export type WeaknessEvidence = Pick<StudyEvent, 'question' | 'round' | 'outcome' | 'answer'> & { day: string }

type Context = {
  course: (question: StudyQuestion) => Course | undefined
  known: (stageId: string) => ReadonlySet<string>
  today: string
  random?: () => number
}

type Candidate = {
  question: StudyQuestion
  history: number
  recent: number
  days: number
  scarcity: number
  confusion: Map<string, number>
}

const dayMs = 86_400_000
const influence: Partial<Record<StudyEvent['outcome'], number>> = {
  correct: 0, incorrect: 1, hint: .65, hint_correct: .65, hint_incorrect: 1,
  revealed: .8, skipped: .35, trace_failed: 1,
}

function difficulty(candidate: Candidate) {
  return .4 * candidate.history + .3 * candidate.recent + .2 * Math.min(1, candidate.days / 30) + .1 * candidate.scarcity
}

function validQuestion(question: StudyQuestion, course: Course, known: ReadonlySet<string>) {
  if (question.kind === 'word' || question.kind === 'sentence' || !question.knowledgeIds.length) return false
  const cardKeys = [...(question.keys ?? []), ...(question.options ?? []), ...(question.target ? [question.target] : [])]
  if (question.kind === 'trace' && question.key) cardKeys.push(question.key)
  if (cardKeys.some(key => !course.kana[key] || !known.has(key))) return false
  if (question.kind === 'listen' || question.kind === 'read' || question.kind === 'pair') {
    if (!cardKeys.every(key => hasStandalonePronunciation(course.kana[key][0]))) return false
    const alternatives = question.keys ?? question.options ?? []
    if (alternatives.length < 2 || new Set(alternatives.map(key => course.kana[key][1])).size !== alternatives.length) return false
  }
  const wordKey = question.kind === 'input' ? question.key : question.word
  if (wordKey) {
    const word = course.words[wordKey]
    if (!word || !known.has('word/' + wordKey)) return false
    const learnedGlyphs = new Set(Object.entries(course.kana).filter(([key]) => known.has(key)).map(([, [glyph]]) => glyph))
    if ([...word.display + word.reading + word.input].some(glyph => !learnedGlyphs.has(glyph))) return false
  }
  return question.knowledgeIds.every(key => known.has(key))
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
      const [glyph, wrong] = item.answer.split('→')
      if (glyph !== wrong && item.question.keys?.includes(glyph) && item.question.keys.includes(wrong)) {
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
      return course && validQuestion(question, course, context.known(question.stageId))
    })
    if (!selected) continue

    // Each day contributes one first-round observation. Immediate retries do not improve the estimate.
    const firstDays = new Map<string, number>()
    const confusion = new Map<string, number>()
    const confusionDays = new Set<string>()
    for (const item of ordered) {
      const result = influence[item.outcome]!
      if (item.round === 0) firstDays.set(item.day, Math.max(result, firstDays.get(item.day) ?? 0))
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
    const firstResults = [...firstDays.values()]
    const history = (firstResults.reduce((sum, value) => sum + value, 0) + .75) / (firstResults.length + 3)
    const recent = (firstResults.slice(0, 3).reduce((sum, value) => sum + value, 0) + .25) / (Math.min(3, firstResults.length) + 1)
    const days = Math.max(0, (Date.parse(context.today) - Date.parse(ordered[0].day)) / dayMs)
    candidates.push({ question: selected.question, history, recent, days, scarcity: 1 / (1 + firstResults.length), confusion })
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
      result.push(adaptChoices(picked, context, random))
    }
  }
  draw(6, candidate => candidate.history >= .3, difficulty)
  draw(2, candidate => candidate.recent >= .4, difficulty)
  draw(2, candidate => candidate.history < .3 && candidate.days >= 7, candidate => 1 + Math.min(candidate.days, 90) / 30)
  draw(10 - result.length, () => true, difficulty)
  return result
}

export function registerWeakness(app: FastifyInstance, store: AppDb, today: () => string) {
  app.get<{ Querystring: { stageId?: string } }>('/api/study/weakness', { preHandler: requireUser }, async (request, reply) => {
    const stageId = request.query.stageId
    if (stageId !== undefined && !stableId.safeParse(stageId).success) return reply.code(400).send({ error: 'invalid_stage' })
    const userId = request.user!.id
    type Row = Omit<WeaknessEvidence, 'question'> & { question: string }
    const rows = store.sqlite.prepare(`
      SELECT question, outcome, round, answer, day FROM study_attempt_events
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
    const questions = selectWeakness(rows.map(row => ({ ...row, question: JSON.parse(row.question) as StudyQuestion })), {
      today: today(),
      known: stage => knownByStage.get(stage) ?? new Set<string>(),
      course: question => {
        const key = question.stageId + '/' + question.version
        if (!courses.has(key)) courses.set(key, getCourse(store, question.stageId, question.version))
        return courses.get(key)
      },
    })
    return { questions }
  })
}
