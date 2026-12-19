import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, ne, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { stableId } from '../../src/shared/course.js'
import { requireAdmin, userProfileFields } from './auth.js'
import { getCourse } from './course.js'
import type { AppDb } from './db.js'
import { getStreak, listCheckins } from './learning.js'
import { courseGrades, courseStages, lessonProgress, sessions, users } from './schema.js'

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

  function learnerStats(user: { id: number }) {
    const days = listCheckins(appDb, user.id)
    const completedLessons = db.select({ count: count() }).from(lessonProgress)
      .where(and(eq(lessonProgress.userId, user.id), eq(lessonProgress.completed, true))).get()!.count
    return { streak: getStreak(days, today()), completedLessons }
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
    return { users: rows.map(user => ({ ...user, ...learnerStats(user) })), total, page, pageSize }
  })

  app.get('/api/admin/users/:id', admin, async (request, reply) => {
    const parsedId = userId.safeParse((request.params as { id: string }).id)
    const query = paging.safeParse(request.query)
    if (!parsedId.success || !query.success) return reply.code(400).send({ error: 'invalid_user' })
    const id = parsedId.data
    const user = db.select(userProfileFields).from(users).where(eq(users.id, id)).get()
    if (!user) return reply.code(404).send({ error: 'user_not_found' })
    const { page, pageSize } = query.data
    const lessons = db.select({
      stageId: lessonProgress.stageId,
      stageName: courseStages.name,
      lessonId: lessonProgress.lessonId,
      completed: lessonProgress.completed,
      currentActivity: lessonProgress.currentActivity,
      independentCorrect: lessonProgress.independentCorrect,
      assistedCorrect: lessonProgress.assistedCorrect,
      updatedAt: lessonProgress.updatedAt,
    }).from(lessonProgress).innerJoin(courseStages, eq(lessonProgress.stageId, courseStages.id))
      .where(eq(lessonProgress.userId, id)).orderBy(desc(lessonProgress.updatedAt)).all()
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
    return updated ? { ...updated, ...learnerStats(updated) } : reply.code(403).send({ error: 'admin_state_protected' })
  })
}
