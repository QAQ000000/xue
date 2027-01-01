import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { stableId } from '../../src/shared/course.js'
import { romanInputLimit } from '../../src/shared/judging.js'
import { pairItem, pairOptions } from '../../src/shared/pairing.js'
import { knowledgeBeforeLesson, leadingReviews, matchesReview, validWarmupQuestion } from '../../src/shared/review.js'
import { isCorrectOutcome, studyErrorReasons } from '../../src/shared/study.js'
import { requireUser } from './auth.js'
import { getCourse } from './course.js'
import { migrate, type AppDb } from './db.js'
import { checkedLessonScore, InvalidStudyScore } from './study-score.js'

const kinds = z.enum(['trace', 'word', 'sentence', 'listen', 'read', 'beat', 'pair', 'input'])
const sources = z.enum(['lesson', 'mistakes', 'weakness'])
const outcomes = z.enum(['introduced', 'correct', 'acceptable', 'retry_available', 'incorrect', 'hint', 'hint_correct', 'hint_incorrect', 'revealed', 'skipped', 'trace_failed'])
const errorReason = z.enum(studyErrorReasons)
const token = z.string().min(1).max(240)
const counter = z.number().int().min(0).max(2_147_483_647)
const draftVersion = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const scope = z.string().regex(/^(practice|lesson:[a-z0-9_-]{1,64}:[a-z0-9_-]{1,64})$/)
const question = z.object({
  id: z.string().min(1).max(7000), stageId: stableId, lessonId: stableId, version: counter, kind: kinds,
  knowledgeIds: z.array(z.string().regex(/^(word\/)?[a-z0-9][a-z0-9_-]{0,63}$/)).max(100),
  target: stableId.optional(), options: z.array(stableId).max(100).optional(),
  word: stableId.optional(), prompt: z.string().max(240).optional(), key: stableId.optional(),
  keys: z.array(stableId).max(100).optional(), supplement: z.boolean().optional(),
  strictRomaji: z.boolean().optional(),
  placement: z.enum(['warmup', 'reappearance']).optional(),
})
const event = z.object({
  question, outcome: outcomes, round: counter, answer: z.string().max(512).optional(),
  expected: z.string().max(512).optional(), score: z.number().finite().min(0).max(100).optional(), instanceId: token,
  immediateRetry: z.boolean().optional(), reason: errorReason.optional(),
})
const stats = z.object({
  firstCorrect: counter, firstWrong: counter, hints: counter, retryCorrect: counter,
  revealed: counter, skipped: counter, assessed: counter, pending: counter,
  reappearanceCorrect: counter.optional(), immediateRetryCorrect: counter.optional(),
  pairActivities: counter.optional(), pairAssessed: counter.optional(), legacyAssisted: counter.optional(),
  pairs: z.object({ total: counter, firstCorrect: counter, firstWrong: counter, retryCorrect: counter }).optional(),
}).passthrough()
const activeTime = z.object({ scope, id: token, activeMs: counter })
const draft = z.object({ scope, id: token, cursor: counter, revision: counter, typed: z.string().max(romanInputLimit), draftVersion })
const session = z.object({
  id: token, source: sources, queue: z.array(question).min(1).max(5000), stats, finished: z.boolean().default(false),
  supplement: z.boolean().optional(),
  nextQueue: z.array(question).max(5000).optional(), pendingIds: z.array(z.string().max(7000)).max(5000).optional(),
  pendingQuestions: z.array(question).max(5000).optional(), activeMs: counter.optional(),
  cursor: counter.optional(), round: counter.optional(), transition: z.boolean().optional(),
  hint: z.boolean().optional(), feedback: event.nullable().optional(), failedTrace: z.number().int().min(0).max(2).optional(),
  typed: z.string().max(romanInputLimit).optional(), draftVersion: draftVersion.optional(),
  inputRetried: z.boolean().optional(), inputRetryReason: errorReason.optional(),
  format: z.literal(2).optional(),
  total: counter.optional(), exercisesCompleted: counter.optional(),
  reappearanceLimit: counter.optional(), reappearances: counter.optional(),
  matched: z.array(stableId).max(100).optional(),
  pairUnscored: z.array(stableId).max(100).optional(),
  pairErrors: z.record(stableId, counter).optional(),
  reappearanceCandidates: z.array(z.object({ question, after: counter, wrongChoice: z.string().max(512).optional() })).max(5000).optional(),
}).passthrough()
const mutation = z.object({
  scope, revision: counter, mutationId: token, session, event: event.optional(),
  pairEvents: z.array(event).min(1).max(100).optional(), complete: z.boolean().optional(), restart: z.boolean().optional(),
}).refine(change => !(change.event && change.pairEvents))
const status = z.enum(['pending', 'consolidating', 'mastered'])
type Outcome = z.infer<typeof outcomes>

export function registerStudy(app: FastifyInstance, store: AppDb, today: () => string) {
  const { sqlite } = store
  migrate(sqlite, 3, `
    CREATE TABLE study_attempt_sessions (
      user_id INTEGER NOT NULL REFERENCES users(id), scope TEXT NOT NULL, revision INTEGER NOT NULL,
      session TEXT NOT NULL, PRIMARY KEY (user_id, scope)
    );
    CREATE TABLE study_mutations (
      user_id INTEGER NOT NULL REFERENCES users(id), scope TEXT NOT NULL, mutation_id TEXT NOT NULL,
      revision INTEGER NOT NULL, PRIMARY KEY(user_id, scope, mutation_id)
    );
    CREATE TABLE study_attempt_events (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), scope TEXT NOT NULL,
      attempt_id TEXT NOT NULL, instance_id TEXT NOT NULL, stage_id TEXT NOT NULL REFERENCES course_stages(id),
      lesson_id TEXT NOT NULL, question_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL,
      source TEXT NOT NULL, outcome TEXT NOT NULL, round INTEGER NOT NULL, question TEXT NOT NULL,
      answer TEXT, expected TEXT, score REAL, created_at TEXT NOT NULL, day TEXT NOT NULL
    );
    CREATE INDEX study_attempt_events_user ON study_attempt_events (user_id, id);
    CREATE UNIQUE INDEX study_attempt_events_result ON study_attempt_events (user_id, attempt_id, instance_id)
      WHERE outcome NOT IN ('hint', 'trace_failed');
    CREATE UNIQUE INDEX study_attempt_events_hint ON study_attempt_events (user_id, attempt_id, instance_id) WHERE outcome = 'hint';
    CREATE TABLE study_mistakes (
      user_id INTEGER NOT NULL REFERENCES users(id), stage_id TEXT NOT NULL REFERENCES course_stages(id),
      lesson_id TEXT NOT NULL, question_id TEXT NOT NULL, question TEXT NOT NULL,
      last_answer TEXT, expected TEXT, errors INTEGER NOT NULL DEFAULT 0, hints INTEGER NOT NULL DEFAULT 0,
      skips INTEGER NOT NULL DEFAULT 0, reveals INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
      first_error_at TEXT NOT NULL, last_error_at TEXT NOT NULL, last_reviewed_at TEXT, last_success_day TEXT,
      status TEXT NOT NULL DEFAULT 'pending', streak INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, stage_id, lesson_id, question_id)
    );
    CREATE INDEX study_mistakes_user_status ON study_mistakes (user_id, status, last_error_at);
    CREATE TABLE study_preferences (
      user_id INTEGER PRIMARY KEY REFERENCES users(id), auto_pronounce INTEGER NOT NULL CHECK (auto_pronounce IN (0, 1))
    );
  `)
  migrate(sqlite, 4, `
    ALTER TABLE study_attempt_events ADD COLUMN immediate_retry INTEGER CHECK (immediate_retry IN (0, 1));
  `)
  migrate(sqlite, 5, `
    ALTER TABLE study_attempt_events ADD COLUMN error_reason TEXT;
    ALTER TABLE study_mistakes ADD COLUMN last_error_reason TEXT;
    DROP INDEX study_attempt_events_result;
    CREATE UNIQUE INDEX study_attempt_events_result ON study_attempt_events (user_id, attempt_id, instance_id)
      WHERE outcome NOT IN ('hint', 'trace_failed', 'retry_available');
    CREATE UNIQUE INDEX study_attempt_events_soft_retry ON study_attempt_events (user_id, attempt_id, instance_id)
      WHERE outcome = 'retry_available';
  `)
  const authenticated = { preHandler: requireUser }
  const selectSession = sqlite.prepare('SELECT revision, session FROM study_attempt_sessions WHERE user_id = ? AND scope = ?')
  const getSession = (user: number, key: string) => {
    const row = selectSession.get(user, key) as { revision: number; session: string } | undefined
    return row ? { revision: row.revision, session: JSON.parse(row.session) } : { revision: 0, session: null }
  }

  app.get('/api/study/session', authenticated, async (request, reply) => {
    const input = z.object({ scope }).safeParse(request.query)
    if (!input.success) return reply.code(400).send({ error: 'invalid_scope' })
    return getSession(request.user!.id, input.data.scope)
  })
  const saveTime = sqlite.prepare(`UPDATE study_attempt_sessions SET session=json_set(session, '$.activeMs', ?)
    WHERE user_id=? AND scope=? AND json_extract(session, '$.id')=?
    AND NOT json_extract(session, '$.finished') AND COALESCE(json_extract(session, '$.activeMs'), 0) < ?`)
  app.patch('/api/study/session/time', authenticated, async (request, reply) => {
    const input = activeTime.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_study_time' })
    const { scope, id, activeMs } = input.data
    saveTime.run(activeMs, request.user!.id, scope, id, activeMs)
    return reply.code(204).send()
  })
  const saveDraft = sqlite.prepare(`UPDATE study_attempt_sessions
    SET session=json_set(session, '$.typed', @typed, '$.draftVersion', @draftVersion)
    WHERE user_id=@user AND scope=@scope AND revision=@revision AND json_extract(session, '$.id')=@id
    AND coalesce(json_extract(session, '$.cursor'), 0)=@cursor
    AND NOT json_extract(session, '$.finished') AND json_extract(session, '$.feedback') IS NULL
    AND json_extract(session, '$.queue[' || CAST(@cursor AS INTEGER) || '].kind')='input'
    AND coalesce(json_extract(session, '$.draftVersion'), 0)<@draftVersion`)
  app.patch('/api/study/session/draft', authenticated, async (request, reply) => {
    const input = draft.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_study_draft' })
    saveDraft.run({ ...input.data, user: request.user!.id })
    return reply.code(204).send()
  })
  app.put('/api/study/session', { ...authenticated, bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    const input = mutation.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_study_mutation' })
    const user = request.user!.id
    const change = input.data
    const [, stage, lesson] = change.scope.split(':')
    const main = change.scope !== 'practice'
    if (main !== (change.session.source === 'lesson') || Boolean(change.complete) !== change.session.finished) {
      return reply.code(400).send({ error: 'invalid_study_scope' })
    }
    const questionRefs = [...change.session.queue, ...change.session.nextQueue ?? [], ...change.session.pendingQuestions ?? [],
      ...change.session.reappearanceCandidates?.map(item => item.question) ?? [],
      ...(change.session.feedback ? [change.session.feedback.question] : []), ...(change.event ? [change.event.question] : []),
      ...change.pairEvents?.map(entry => entry.question) ?? []]
    if (change.session.supplement && (!main || questionRefs.some(item =>
      item.placement === 'warmup' || (item.kind !== 'trace' && item.kind !== 'word')))) {
      return reply.code(400).send({ error: 'invalid_study_supplement' })
    }
    if (change.session.cursor !== undefined &&
      (change.session.finished ? change.session.cursor !== change.session.queue.length : change.session.cursor >= change.session.queue.length)) {
      return reply.code(400).send({ error: 'invalid_study_cursor' })
    }
    const version = questionRefs[0]?.version
    if (main && (version === undefined || questionRefs.some(item => item.version !== version))) {
      return reply.code(400).send({ error: 'invalid_study_version' })
    }
    const warmups = change.session.queue.filter(item => item.placement === 'warmup')
    if (warmups.length > 3 || warmups.some((item, index) => item !== change.session.queue[index]) ||
      (!main && questionRefs.some(item => item.placement)) ||
      (change.event?.question.placement && !change.session.queue.some(item =>
        item.id === change.event?.question.id && item.placement === change.event.question.placement)) ||
      (change.event?.question.placement && change.event.round !== Number(change.event.question.placement === 'reappearance'))) {
      return reply.code(400).send({ error: 'invalid_study_placement' })
    }
    const courses = new Map<string, ReturnType<typeof getCourse>>()
    const learned = warmups.length ? new Set(sqlite.prepare(
      'SELECT knowledge_id FROM user_knowledge WHERE user_id=? AND stage_id=?',
    ).pluck().all(user, stage) as string[]) : undefined
    let oldKnowledge: Set<string> | undefined
    for (const item of questionRefs) {
      const key = item.stageId + '/' + item.version
      if (!courses.has(key)) courses.set(key, getCourse(store, item.stageId, item.version))
      const course = courses.get(key)
      const warmup = item.placement === 'warmup'
      if ((main && (stage !== item.stageId || (!warmup && lesson !== item.lessonId))) || !course?.lessons.some(entry => entry.id === item.lessonId) ||
        !item.knowledgeIds.every(id => id.startsWith('word/') ? Object.hasOwn(course.words, id.slice(5)) : Object.hasOwn(course.kana, id)) ||
        ![item.target, ...item.options ?? [], ...item.keys ?? []].every(id => !id || Object.hasOwn(course.kana, id)) ||
        (item.word && !Object.hasOwn(course.words, item.word)) ||
        (item.kind === 'sentence'
          ? !course.lessons.find(entry => entry.id === item.lessonId)?.activities.some(activity => activity.type === 'sentence' && activity.id === item.key)
          : item.key && !Object.hasOwn(['input', 'word'].includes(item.kind) ? course.words : course.kana, item.key))) {
        return reply.code(400).send({ error: 'invalid_study_question' })
      }
      if (warmup) {
        const active = course.lessons.find(entry => entry.id === lesson)
        const origin = course.lessons.findIndex(entry => entry.id === item.lessonId)
        if (!active || !learned || (origin >= course.lessons.indexOf(active) &&
          (item.lessonId !== lesson || !leadingReviews(active).some(review => matchesReview(item, review)))) ||
          !validWarmupQuestion(item, course, oldKnowledge ??= knowledgeBeforeLesson(course, lesson, learned))) {
          return reply.code(400).send({ error: 'invalid_study_question' })
        }
      }
    }
    const applyChange = sqlite.transaction(() => {
      const existing = getSession(user, change.scope)
      if (sqlite.prepare('SELECT 1 FROM study_mutations WHERE user_id=? AND scope=? AND mutation_id=?').get(user, change.scope, change.mutationId)) return existing
      const replaced = existing.session && existing.session.id !== change.session.id
      if (existing.revision !== change.revision || (replaced && !(change.restart && existing.session.finished)) ||
        (existing.session?.finished && !replaced)) return null
      if (!replaced && existing.session && ((main && existing.session.queue[0]?.version !== version) ||
        Boolean(existing.session.supplement) !== Boolean(change.session.supplement) ||
        (existing.session.format === 2 && change.session.format !== 2))) return null
      if (change.session.supplement && (!existing.session || replaced) && !sqlite.prepare(
        'SELECT 1 FROM lesson_progress WHERE user_id=? AND stage_id=? AND lesson_id=? AND completed=1',
      ).get(user, stage, lesson)) return 'invalid_study_supplement' as const
      if (!replaced && existing.session?.activeMs !== undefined) {
        change.session.activeMs = Math.max(change.session.activeMs ?? 0, existing.session.activeMs)
      }
      if (!change.event && !replaced && existing.session && existing.session.cursor === change.session.cursor &&
        (existing.session.draftVersion ?? 0) > (change.session.draftVersion ?? 0)) {
        change.session.typed = existing.session.typed
        change.session.draftVersion = existing.session.draftVersion
      }
      if (change.pairEvents && (replaced || !validPairEvents(existing.session, change.pairEvents, courses))) return 'invalid_pair_event' as const
      if (!validImmediateRetry(replaced ? null : existing.session, change.session, change.event)) return 'invalid_study_retry' as const
      const now = new Date().toISOString()
      const day = today()
      if (change.event) recordEvent(user, change, change.event, now, day)
      for (const entry of change.pairEvents ?? []) recordEvent(user, change, entry, now, day)
      // Include this mutation's events in the check. A failed check rolls back their side effects too.
      const score = change.complete && main
        ? checkedLessonScore(sqlite, user, change.scope, change.session, replaced ? null : existing.session)
        : null
      if (change.complete && change.session.supplement) {
        // Only legacy clients stored a supplement's resume pointer on the original completion.
        sqlite.prepare(`UPDATE lesson_progress SET session=NULL WHERE user_id=? AND stage_id=? AND lesson_id=?
          AND json_extract(session,'$.supplement')=1`).run(user, stage, lesson)
      } else if (score) {
        sqlite.prepare(`INSERT INTO lesson_progress (user_id,stage_id,lesson_id,completed,current_activity,independent_correct,assisted_correct,version,session,updated_at)
          VALUES (?,?,?,1,0,?,?,?,NULL,?) ON CONFLICT(user_id,stage_id,lesson_id) DO UPDATE SET completed=1,session=NULL,
          independent_correct=max(independent_correct,excluded.independent_correct), assisted_correct=max(assisted_correct,excluded.assisted_correct),
          version=excluded.version,updated_at=excluded.updated_at`).run(user, stage, lesson, score.firstCorrect, score.assisted, version, now)
      }
      const revision = existing.revision + 1
      sqlite.prepare(`INSERT INTO study_attempt_sessions VALUES (?,?,?,?)
        ON CONFLICT(user_id,scope) DO UPDATE SET revision=excluded.revision,session=excluded.session`)
        .run(user, change.scope, revision, JSON.stringify(change.session))
      sqlite.prepare('INSERT INTO study_mutations VALUES (?,?,?,?)').run(user, change.scope, change.mutationId, revision)
      return { revision, session: change.session }
    })
    let result
    try {
      result = applyChange.immediate()
    } catch (error) {
      if (!(error instanceof InvalidStudyScore)) throw error
      return reply.code(400).send({ error: 'invalid_study_score' })
    }
    if (!result) return reply.code(409).send({ error: 'study_conflict', ...getSession(user, change.scope) })
    if (typeof result === 'string') return reply.code(400).send({ error: result })
    return result
  })

  function recordEvent(user: number, change: z.infer<typeof mutation>, entry: z.infer<typeof event>, now: string, day: string) {
    const item = entry.question
    const source = item.placement === 'warmup' ? 'warmup' : change.session.supplement ? 'supplement' : change.session.source
    const key = [user, item.stageId, item.lessonId, item.id] as const
    if (entry.outcome === 'trace_failed' && sqlite.prepare(`SELECT 1 FROM study_attempt_events
      WHERE user_id=? AND attempt_id=? AND instance_id=? AND outcome='trace_failed' AND coalesce(immediate_retry,0)=?`)
      .get(user, change.session.id, entry.instanceId, Number(!!entry.immediateRetry))) return
    const stored = sqlite.prepare(`INSERT OR IGNORE INTO study_attempt_events
      (user_id,scope,attempt_id,instance_id,stage_id,lesson_id,question_id,version,kind,source,outcome,round,question,answer,expected,score,created_at,day,immediate_retry,error_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(user, change.scope, change.session.id, entry.instanceId, item.stageId, item.lessonId, item.id,
      item.version, item.kind, source, entry.outcome, entry.round,
      JSON.stringify(item), entry.answer ?? null, entry.expected ?? null, entry.score ?? null, now, day,
      change.session.format === 2 ? Number(!!entry.immediateRetry) : null, entry.reason ?? null)
    if (!stored.changes) return
    const outcome: Outcome = entry.outcome
    const wrong = outcome === 'incorrect' || outcome === 'hint_incorrect'
    const taughtTrace = item.kind === 'trace' && (isCorrectOutcome(outcome) || ['hint_correct', 'skipped', 'revealed'].includes(outcome) ||
      (change.session.source === 'lesson' && !item.placement && (wrong || (outcome === 'trace_failed' && entry.immediateRetry))))
    if (item.placement !== 'warmup' && (outcome === 'introduced' || taughtTrace)) {
      const learn = sqlite.prepare('INSERT OR IGNORE INTO user_knowledge (user_id,stage_id,knowledge_id,learned_at) VALUES (?,?,?,?)')
      for (const id of item.knowledgeIds) learn.run(user, item.stageId, id, now)
    }
    sqlite.prepare('INSERT OR IGNORE INTO checkins (user_id,day) VALUES (?,?)').run(user, day)
    sqlite.prepare('UPDATE users SET last_seen_at=? WHERE id=?').run(now, user)
    if (outcome === 'introduced' || outcome === 'retry_available') return
    if (isCorrectOutcome(outcome)) {
      const prior = sqlite.prepare('SELECT streak,last_success_day FROM study_mistakes WHERE user_id=? AND stage_id=? AND lesson_id=? AND question_id=?')
        .get(...key) as { streak: number; last_success_day: string | null } | undefined
      if (!prior) return
      const count = entry.round === 0 && !entry.immediateRetry && prior.last_success_day !== day
      const streak = prior.streak + Number(count)
      sqlite.prepare(`UPDATE study_mistakes SET last_reviewed_at=?,status=?,streak=?,last_success_day=?
        WHERE user_id=? AND stage_id=? AND lesson_id=? AND question_id=?`)
        .run(now, streak >= 3 ? 'mastered' : 'consolidating', streak, count ? day : prior.last_success_day, ...key)
      return
    }
    const errors = Number(wrong && item.kind !== 'trace')
    const hints = Number(outcome === 'hint')
    const skips = Number(outcome === 'skipped')
    const reveals = Number(outcome === 'revealed')
    const failures = Number(outcome === 'trace_failed' || (wrong && item.kind === 'trace'))
    const { placement: _placement, ...mistakeQuestion } = item
    sqlite.prepare(`INSERT INTO study_mistakes
      (user_id,stage_id,lesson_id,question_id,question,last_answer,expected,errors,hints,skips,reveals,failures,first_error_at,last_error_at,last_success_day,last_error_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?) ON CONFLICT(user_id,stage_id,lesson_id,question_id) DO UPDATE SET
      question=excluded.question,last_answer=coalesce(excluded.last_answer,last_answer),expected=coalesce(excluded.expected,expected),
      errors=errors+excluded.errors,hints=hints+excluded.hints,skips=skips+excluded.skips,reveals=reveals+excluded.reveals,
      failures=failures+excluded.failures,last_error_at=excluded.last_error_at,last_error_reason=excluded.last_error_reason,status='pending',streak=0,
      last_success_day=CASE WHEN last_success_day=? THEN last_success_day ELSE NULL END`)
      .run(...key, JSON.stringify(mistakeQuestion), outcome === 'hint_correct' ? null : entry.answer ?? null, entry.expected ?? null,
        errors,hints,skips,reveals,failures,now,now,entry.reason ?? null,day)
  }

  app.get('/api/study/pending', authenticated, async request => {
    const user = request.user!.id
    const rows = sqlite.prepare(`SELECT stage_id || '/' || lesson_id AS key,count(*) AS count
      FROM study_mistakes WHERE user_id=? AND status!='mastered' GROUP BY stage_id,lesson_id`).all(user) as { key: string; count: number }[]
    const active = sqlite.prepare(`SELECT scope FROM study_attempt_sessions WHERE user_id=? AND json_extract(session,'$.finished')=0`)
      .all(user) as { scope: string }[]
    return { lessons: Object.fromEntries(rows.map(row => [row.key, row.count])),
      activeLessons: active.filter(row => row.scope.startsWith('lesson:')).map(row => row.scope.slice(7).replace(':', '/')),
      resumePractice: active.some(row => row.scope === 'practice') }
  })

  app.get('/api/study/mistakes', authenticated, async (request, reply) => {
    const input = z.object({ stageId: stableId.optional(), gradeId: stableId.optional(), lessonId: stableId.optional(),
      status: status.optional(), kind: kinds.optional(), sort: z.enum(['recent','errors']).default('recent'),
      page: z.coerce.number().int().min(1).max(10_000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
    }).safeParse(request.query)
    if (!input.success) return reply.code(400).send({ error: 'invalid_mistake_filter' })
    const filter = input.data
    const clauses = ['m.user_id=?']
    const args: (string | number)[] = [request.user!.id]
    for (const [field, value] of [['m.stage_id', filter.stageId], ['s.grade_id', filter.gradeId],
      ['m.lesson_id', filter.lessonId], ["json_extract(m.question,'$.kind')", filter.kind]] as const) {
      if (value) { clauses.push(field + '=?'); args.push(value) }
    }
    const counts = { pending: 0, consolidating: 0, mastered: 0 }
    const from = ' FROM study_mistakes m JOIN course_stages s ON s.id=m.stage_id WHERE '
    for (const row of sqlite.prepare('SELECT m.status,count(*) AS count' + from + clauses.join(' AND ') + ' GROUP BY m.status').all(...args) as { status: keyof typeof counts; count: number }[]) counts[row.status] = row.count
    if (filter.status) { clauses.push('m.status=?'); args.push(filter.status) }
    const order = filter.sort === 'errors' ? '(m.errors+m.failures) DESC,' : ''
    const rows = sqlite.prepare(`SELECT m.question,m.expected,m.last_answer AS lastAnswer,m.last_error_reason AS lastErrorReason,m.errors,m.hints,m.skips,m.reveals,m.failures,
      m.first_error_at AS firstErrorAt,m.last_error_at AS lastErrorAt,m.last_reviewed_at AS lastReviewedAt,m.status,m.streak,
      s.grade_id AS gradeId` + from + clauses.join(' AND ') +
      ' ORDER BY ' + order + 'm.last_error_at DESC,m.stage_id,m.lesson_id,m.question_id LIMIT ? OFFSET ?')
      .all(...args, filter.pageSize, (filter.page - 1) * filter.pageSize) as { question: string }[]
    return { items: rows.map(row => ({ ...row, question: JSON.parse(row.question) })), counts,
      total: filter.status ? counts[filter.status] : Object.values(counts).reduce((sum, count) => sum + count, 0),
      page: filter.page, pageSize: filter.pageSize }
  })
  app.get('/api/study/preferences', authenticated, async request => {
    const preference = sqlite.prepare('SELECT auto_pronounce FROM study_preferences WHERE user_id=?').get(request.user!.id) as { auto_pronounce: number } | undefined
    return { autoPronounce: preference?.auto_pronounce !== 0 }
  })
  app.patch('/api/study/preferences', authenticated, async (request, reply) => {
    const preference = z.object({ autoPronounce: z.boolean() }).safeParse(request.body)
    if (!preference.success) return reply.code(400).send({ error: 'invalid_study_preferences' })
    sqlite.prepare('INSERT INTO study_preferences VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET auto_pronounce=excluded.auto_pronounce')
      .run(request.user!.id, Number(preference.data.autoPronounce))
    return preference.data
  })
}

function validImmediateRetry(
  saved: z.infer<typeof session> | null,
  next: z.infer<typeof session>,
  entry?: z.infer<typeof event>,
) {
  const cursor = saved?.cursor ?? 0
  const current = saved?.queue[cursor]
  const following = next.queue[cursor]
  const sameActivity = current && cursor === next.cursor && following?.id === current.id && following.placement === current.placement
  if (entry?.outcome === 'acceptable' && entry.question.kind !== 'input') return false
  if (entry?.outcome === 'retry_available') {
    if (!sameActivity || !current || saved?.feedback || next.feedback || entry.immediateRetry || !entry.reason ||
      entry.question.id !== current.id || entry.question.kind !== current.kind || entry.question.placement !== current.placement ||
      entry.question.stageId !== current.stageId || entry.question.lessonId !== current.lessonId || entry.question.version !== current.version ||
      entry.instanceId !== `${entry.round}-${cursor}` || entry.round !== Number(current.placement === 'reappearance')) return false
    if (current.kind === 'input') {
      return current.placement !== 'reappearance' && !saved?.inputRetried && next.inputRetried && next.inputRetryReason === entry.reason
    }
    return current.kind === 'trace' && !saved?.failedTrace && next.failedTrace === 1
  }
  if (!entry && sameActivity && saved?.format === 2 && current.kind === 'trace' &&
    (next.failedTrace ?? 0) < (saved.failedTrace ?? 0)) return false
  if (current?.kind !== 'input') return true
  if (sameActivity && (Boolean(next.inputRetried) !== Boolean(saved?.inputRetried) || next.inputRetryReason !== saved?.inputRetryReason)) return false
  return !entry || entry.question.id !== current.id || Boolean(entry.immediateRetry) === Boolean(saved?.inputRetried)
}

function validPairEvents(
  saved: z.infer<typeof session> | null,
  entries: z.infer<typeof event>[],
  courses: Map<string, ReturnType<typeof getCourse>>,
) {
  const cursor = saved?.cursor ?? 0
  const parent = saved?.queue[cursor]
  if (saved?.feedback || parent?.kind !== 'pair' || !parent.keys) return false
  const course = courses.get(parent.stageId + '/' + parent.version)
  if (!course) return false
  const remaining = parent.keys.filter(key => !saved?.matched?.includes(key))
  const targets = new Set(entries.map(entry => entry.question.target))
  const abandon = ['revealed', 'skipped'].includes(entries[0].outcome)
  if (targets.size !== entries.length || (abandon ? remaining.length !== entries.length : entries.length !== 1)) return false
  const round = Number(parent.placement === 'reappearance')
  return entries.every(entry => {
    const target = entry.question.target
    if (!target || !remaining.includes(target)) return false
    const item = pairItem(parent, target)
    const errors = saved?.pairErrors?.[target] ?? 0
    if (entry.question.id !== item.id || entry.question.kind !== 'pair' || entry.question.stageId !== item.stageId ||
      entry.question.lessonId !== item.lessonId || entry.question.version !== item.version || entry.question.placement !== item.placement ||
      entry.question.knowledgeIds.length !== 1 || entry.question.knowledgeIds[0] !== target ||
      entry.question.keys?.join() !== item.keys?.join() || entry.question.options?.join() !== item.options?.join() ||
      entry.round !== round || Boolean(entry.immediateRetry) !== (errors > 0) ||
      entry.instanceId !== [round, cursor, 'pair', parent.keys!.indexOf(target), errors].join('-') ||
      entry.expected !== course.kana[target]?.[1]) return false
    if (abandon) return entry.outcome === entries[0].outcome && entry.answer === undefined
    const options = pairOptions(parent).filter(key => !saved?.matched?.includes(key))
    if (entry.outcome === 'correct' || entry.outcome === 'hint_correct') {
      return entry.answer === entry.expected && entry.outcome === (saved?.hint ? 'hint_correct' : 'correct')
    }
    return entry.outcome === (saved?.hint ? 'hint_incorrect' : 'incorrect') &&
      options.some(key => key !== target && course.kana[key]?.[1] === entry.answer)
  })
}
