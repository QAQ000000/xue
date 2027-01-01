import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { stableId } from '../../src/shared/course.js'
import { requireAdmin, userProfileFields } from './auth.js'
import { getCourse } from './course.js'
import type { AppDb } from './db.js'
import { getStreak, listCheckins } from './learning.js'
import { checkins, courseGrades, courseStages, lessonProgress, sessions, users } from './schema.js'

const editItem = z.object({ name: z.string().trim().min(1).max(32), position: z.number().int().min(1).max(10_000).optional() })
const createItem = editItem.extend({ id: stableId.optional() })
const userId = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const paging = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export function getCatalog(appDb: AppDb) {
  const { db } = appDb
  const grades = db.select().from(courseGrades).orderBy(asc(courseGrades.position), asc(courseGrades.id)).all()
  const stages = db.select({
    id: courseStages.id,
    gradeId: courseStages.gradeId,
    name: courseStages.name,
    position: courseStages.position,
    version: courseStages.version,
    lessonCount: courseStages.lessonCount,
    importedAt: courseStages.importedAt,
  }).from(courseStages).orderBy(asc(courseStages.position), asc(courseStages.id)).all().map(stage => (
    stage.version === 0 ? { ...stage, lessonCount: getCourse(appDb, stage.id, 0)?.lessons.length ?? 0 } : stage
  ))
  return { grades: grades.map(grade => ({ ...grade, stages: stages.filter(stage => stage.gradeId === grade.id) })) }
}

function reorder(
  items: { id: string; position: number }[],
  id: string,
  position: number,
  write: (id: string, position: number) => void,
) {
  const ordered = items.filter(item => item.id !== id)
  ordered.splice(position - 1, 0, { id, position })
  ordered.forEach((item, index) => {
    if (item.id === id || item.position !== index + 1) write(item.id, index + 1)
  })
}

function learnerLessons(store: AppDb, userId: number) {
  const { db, sqlite } = store
  const progress = db.select({
    stageId: lessonProgress.stageId, lessonId: lessonProgress.lessonId, version: lessonProgress.version,
    completed: lessonProgress.completed, currentActivity: lessonProgress.currentActivity,
    independentCorrect: lessonProgress.independentCorrect, assistedCorrect: lessonProgress.assistedCorrect,
    updatedAt: lessonProgress.updatedAt,
    legacyActive: sql<number>`${lessonProgress.session} IS NOT NULL`,
    legacySupplement: sql<number | null>`json_extract(${lessonProgress.session}, '$.supplement')`,
  }).from(lessonProgress).where(eq(lessonProgress.userId, userId)).orderBy(desc(lessonProgress.updatedAt)).all()
  const active = sqlite.prepare(`SELECT scope, json_extract(session,'$.queue[0].version') AS version,
      json_extract(session,'$.cursor') AS cursor, json_extract(session,'$.supplement') AS supplement
    FROM study_attempt_sessions WHERE user_id=? AND scope LIKE 'lesson:%' AND json_extract(session,'$.finished')=0`)
    .all(userId) as { scope: string; version: number; cursor: number | null; supplement: number | null }[]
  if (!active.length && !progress.length) return []
  const stages = new Map(db.select({ id: courseStages.id, name: courseStages.name }).from(courseStages).all().map(s => [s.id, s.name]))
  const titles = new Map<string, Map<string, string>>()
  function lessonTitle(stage: string, lesson: string, version: number) {
    const key = stage + '/' + version
    if (!titles.has(key)) {
      const course = getCourse(store, stage, version)
      titles.set(key, new Map(course?.lessons.map(item => [item.id, item.title])))
    }
    return titles.get(key)?.get(lesson) ?? '关卡名称不可用'
  }

  // A warmup can reference an earlier lesson. The scope identifies the lesson being studied.
  const records = new Map(progress.map(row => [`lesson:${row.stageId}:${row.lessonId}`, row]))
  const attempts = new Map(active.map(row => [row.scope, row]))
  return [...new Set([...attempts.keys(), ...records.keys()])].map(scope => {
    const [, stageId, lessonId] = scope.split(':')
    const saved = records.get(scope)
    const attempt = attempts.get(scope)
    const completed = saved?.completed ?? false
    const version = attempt?.version ?? saved!.version
    const supplement = attempt ? attempt.supplement : saved?.legacySupplement
    const status = !completed ? 'learning' : !attempt && !saved?.legacyActive ? 'completed' : supplement ? 'supplement' : 'replay'
    return {
      stageId, stageName: stages.get(stageId), lessonId, version, lessonTitle: lessonTitle(stageId, lessonId, version),
      completed, status, currentActivity: attempt?.cursor ?? saved?.currentActivity ?? 0,
      completedTitle: saved?.completed && saved.version !== version ? lessonTitle(stageId, lessonId, saved.version) : null,
      independentCorrect: saved?.independentCorrect ?? 0, assistedCorrect: saved?.assistedCorrect ?? 0,
      updatedAt: saved?.updatedAt ?? null,
    }
  })
}

export function registerAdmin(app: FastifyInstance, appDb: AppDb, today: () => string) {
  const { db } = appDb
  const admin = { preHandler: requireAdmin }
  const currentGrades = () => db.select().from(courseGrades).orderBy(asc(courseGrades.position), asc(courseGrades.id)).all()
  const currentStages = (gradeId: string) => db.select().from(courseStages).where(eq(courseStages.gradeId, gradeId))
    .orderBy(asc(courseStages.position), asc(courseStages.id)).all()

  app.get('/api/admin/courses', admin, async () => getCatalog(appDb))

  app.post('/api/admin/grades', admin, async (request, reply) => {
    const input = createItem.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_grade' })
    const items = currentGrades()
    const { id = 'grade-' + randomUUID(), name, position = items.length + 1 } = input.data
    if (position > items.length + 1) return reply.code(400).send({ error: 'invalid_position' })
    if (items.some(item => item.id === id || item.name === name)) return reply.code(409).send({ error: 'grade_exists' })
    db.transaction(tx => {
      tx.insert(courseGrades).values({ id, name, position }).run()
      reorder(items, id, position, (key, value) => tx.update(courseGrades).set({ position: value }).where(eq(courseGrades.id, key)).run())
    })
    return reply.code(201).send({ id, name, position, stages: [] })
  })

  app.patch('/api/admin/grades/:id', admin, async (request, reply) => {
    const input = editItem.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_grade' })
    const { id } = request.params as { id: string }
    const items = currentGrades()
    const current = items.find(item => item.id === id)
    if (!current) return reply.code(404).send({ error: 'grade_not_found' })
    const { name, position = current.position } = input.data
    if (position > items.length) return reply.code(400).send({ error: 'invalid_position' })
    if (items.some(item => item.id !== id && item.name === name)) return reply.code(409).send({ error: 'grade_exists' })
    db.transaction(tx => {
      tx.update(courseGrades).set({ name }).where(eq(courseGrades.id, id)).run()
      reorder(items, id, position, (key, value) => tx.update(courseGrades).set({ position: value }).where(eq(courseGrades.id, key)).run())
    })
    return { id, name, position }
  })

  app.post('/api/admin/grades/:gradeId/stages', admin, async (request, reply) => {
    const { gradeId } = request.params as { gradeId: string }
    const input = createItem.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_stage' })
    if (!db.select({ id: courseGrades.id }).from(courseGrades).where(eq(courseGrades.id, gradeId)).get()) {
      return reply.code(404).send({ error: 'grade_not_found' })
    }
    const items = currentStages(gradeId)
    const { id = 'stage-' + randomUUID(), name, position = items.length + 1 } = input.data
    if (position > items.length + 1) return reply.code(400).send({ error: 'invalid_position' })
    if (items.some(item => item.name === name) || db.select({ id: courseStages.id }).from(courseStages).where(eq(courseStages.id, id)).get()) {
      return reply.code(409).send({ error: 'stage_exists' })
    }
    db.transaction(tx => {
      tx.insert(courseStages).values({ id, gradeId, name, position }).run()
      reorder(items, id, position, (key, value) => tx.update(courseStages).set({ position: value }).where(eq(courseStages.id, key)).run())
    })
    return reply.code(201).send({ id, gradeId, name, position, lessonCount: 0, importedAt: null, version: 0 })
  })

  app.patch('/api/admin/stages/:id', admin, async (request, reply) => {
    const input = editItem.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_stage' })
    const { id } = request.params as { id: string }
    const current = db.select().from(courseStages).where(eq(courseStages.id, id)).get()
    if (!current) return reply.code(404).send({ error: 'stage_not_found' })
    const items = currentStages(current.gradeId)
    const { name, position = current.position } = input.data
    if (position > items.length) return reply.code(400).send({ error: 'invalid_position' })
    if (items.some(item => item.id !== id && item.name === name)) return reply.code(409).send({ error: 'stage_exists' })
    db.transaction(tx => {
      tx.update(courseStages).set({ name }).where(eq(courseStages.id, id)).run()
      reorder(items, id, position, (key, value) => tx.update(courseStages).set({ position: value }).where(eq(courseStages.id, key)).run())
    })
    return { id, gradeId: current.gradeId, name, position, version: current.version, lessonCount: current.lessonCount, importedAt: current.importedAt }
  })

  function withLearnerStats<T extends { id: number }>(rows: T[]) {
    if (!rows.length) return []
    const ids = rows.map(row => row.id)
    const completed = db.select({ userId: lessonProgress.userId, total: count() }).from(lessonProgress)
      .where(and(inArray(lessonProgress.userId, ids), eq(lessonProgress.completed, true))).groupBy(lessonProgress.userId).all()
    const counts = new Map(completed.map(row => [row.userId, row.total]))
    const days = new Map<number, string[]>(ids.map(id => [id, []]))
    for (const row of db.select().from(checkins).where(inArray(checkins.userId, ids)).orderBy(desc(checkins.day)).all()) {
      days.get(row.userId)!.push(row.day)
    }
    const day = today()
    return rows.map(user => ({ ...user, streak: getStreak(days.get(user.id)!, day), completedLessons: counts.get(user.id) ?? 0 }))
  }

  app.get('/api/admin/users', admin, async (request, reply) => {
    const input = paging.extend({
      q: z.string().trim().max(64).default(''),
      status: z.enum(['all', 'active', 'disabled']).default('all'),
    }).safeParse(request.query)
    if (!input.success) return reply.code(400).send({ error: 'invalid_search' })
    const { q, page, pageSize, status } = input.data
    const filter = and(
      q ? or(sql`instr(lower(${users.username}), lower(${q})) > 0`, sql`instr(${users.nickname}, ${q}) > 0`) : undefined,
      status === 'all' ? undefined : eq(users.disabled, status === 'disabled'),
    )
    const total = db.select({ count: count() }).from(users).where(filter).get()!.count
    const rows = db.select(userProfileFields).from(users).where(filter)
      .orderBy(desc(users.lastSeenAt), desc(users.id)).limit(pageSize).offset((page - 1) * pageSize).all()
    return { users: withLearnerStats(rows), total, page, pageSize }
  })

  app.get('/api/admin/users/:id', admin, async (request, reply) => {
    const parsedId = userId.safeParse((request.params as { id: string }).id)
    const query = paging.safeParse(request.query)
    if (!parsedId.success || !query.success) return reply.code(400).send({ error: 'invalid_user' })
    const id = parsedId.data
    const user = db.select(userProfileFields).from(users).where(eq(users.id, id)).get()
    if (!user) return reply.code(404).send({ error: 'user_not_found' })
    const { page, pageSize } = query.data
    const lessons = learnerLessons(appDb, id)
    const days = listCheckins(appDb, id)
    return {
      user: { ...user, streak: getStreak(days, today()), completedLessons: lessons.filter(lesson => lesson.completed).length },
      lessons,
      checkins: days.slice((page - 1) * pageSize, page * pageSize),
      totalCheckins: days.length,
      page,
      pageSize,
    }
  })

  app.patch('/api/admin/users/:id', admin, async (request, reply) => {
    const parsedId = userId.safeParse((request.params as { id: string }).id)
    const input = z.object({ disabled: z.boolean() }).safeParse(request.body)
    if (!parsedId.success || !input.success) return reply.code(400).send({ error: 'invalid_user' })
    const id = parsedId.data
    const user = db.select(userProfileFields).from(users).where(eq(users.id, id)).get()
    if (!user) return reply.code(404).send({ error: 'user_not_found' })
    if (user.role === 'admin') return reply.code(403).send({ error: 'admin_state_protected' })
    const updated = db.transaction(tx => {
      const saved = tx.update(users).set(input.data)
        .where(and(eq(users.id, id), ne(users.role, 'admin'))).returning(userProfileFields).get()
      if (saved && input.data.disabled) tx.delete(sessions).where(eq(sessions.userId, id)).run()
      return saved
    })
    return updated ? withLearnerStats([updated])[0] : reply.code(403).send({ error: 'admin_state_protected' })
  })
}
