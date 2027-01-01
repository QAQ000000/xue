import { and, desc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { stableId } from '../../src/shared/course.js'
import { requireUser } from './auth.js'
import { getCourse } from './course.js'
import type { AppDb } from './db.js'
import { checkins, lessonProgress, studyEvents, userKnowledge, users } from './schema.js'

const knowledgeIdentifier = z.string().regex(/^(?:word\/)?[a-z0-9][a-z0-9_-]{0,63}$/)
const count = z.number().int().min(0).max(1_000_000)
const versionNumber = z.number().int().min(0).max(2_147_483_647)
const progressInput = z.object({
  stageId: stableId.default('hiragana'),
  currentActivity: count.optional(),
  completed: z.boolean().optional(),
  independentCorrect: count.optional(),
  assistedCorrect: count.optional(),
  version: versionNumber.optional(),
  session: z.record(z.string(), z.unknown()).nullable().optional(),
})

const eventInput = z.object({
  stageId: stableId.default('hiragana'),
  lessonId: stableId,
  version: versionNumber.optional(),
  activityType: z.string().trim().min(1).max(64),
  correct: z.boolean(),
  usedHint: z.boolean().default(false),
  knowledgeIds: z.array(knowledgeIdentifier).max(100).default([]),
  eventId: z.string().min(1).max(128).refine(id => id.trim().length > 0),
})

export function createStudyCalendar(timeZone: string, clock = () => new Date()) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return () => formatter.format(clock())
}

export function getStreak(days: string[], today: string) {
  const cursor = new Date(today + 'T00:00:00Z')
  if (days[0] !== today) cursor.setUTCDate(cursor.getUTCDate() - 1)
  let streak = 0
  for (const day of days) {
    if (day !== cursor.toISOString().slice(0, 10)) break
    streak++
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return streak
}

export function listCheckins({ db }: AppDb, userId: number) {
  return db.select({ day: checkins.day }).from(checkins).where(eq(checkins.userId, userId))
    .orderBy(desc(checkins.day)).all().map(({ day }) => day)
}

export function registerLearning(app: FastifyInstance, appDb: AppDb, today: () => string) {
  const { db } = appDb
  const authenticated = { preHandler: requireUser }

  app.get('/api/me', authenticated, async request => {
    const user = request.user!
    const days = listCheckins(appDb, user.id)
    return { ...user, streak: getStreak(days, today()), checkins: days.slice(0, 7), today: today() }
  })

  app.get('/api/progress', authenticated, async request => {
    const userId = request.user!.id
    const lessons = db.select().from(lessonProgress).where(eq(lessonProgress.userId, userId)).all()
    const known = db.select().from(userKnowledge).where(eq(userKnowledge.userId, userId)).all()
    const knowledgeByStage: Record<string, string[]> = Object.create(null)
    for (const item of known) (knowledgeByStage[item.stageId] ??= []).push(item.knowledgeId)
    return { lessons, knowledgeByStage, knowledgeIds: knowledgeByStage.hiragana ?? [] }
  })

  app.put('/api/progress/:lessonId', { ...authenticated, bodyLimit: 96 * 1024 }, async (request, reply) => {
    const lessonId = stableId.safeParse((request.params as { lessonId: string }).lessonId)
    const input = progressInput.safeParse(request.body)
    if (!lessonId.success || !input.success) return reply.code(400).send({ error: 'invalid_progress' })
    const { stageId, version, currentActivity, completed, session, independentCorrect, assistedCorrect } = input.data
    const course = getCourse(appDb, stageId, version)
    if (!course?.lessons.some(lesson => lesson.id === lessonId.data)) return reply.code(404).send({ error: 'lesson_not_found' })
    const updatedAt = new Date().toISOString()
    const saved = db.insert(lessonProgress).values({
      userId: request.user!.id, stageId, lessonId: lessonId.data, currentActivity, completed,
      independentCorrect, assistedCorrect, version: course.version, session, updatedAt,
    }).onConflictDoUpdate({
      target: [lessonProgress.userId, lessonProgress.stageId, lessonProgress.lessonId],
      set: {
        currentActivity,
        version,
        session,
        completed: completed ? true : undefined,
        independentCorrect: independentCorrect === undefined ? undefined : sql`max(${lessonProgress.independentCorrect}, ${independentCorrect})`,
        assistedCorrect: assistedCorrect === undefined ? undefined : sql`max(${lessonProgress.assistedCorrect}, ${assistedCorrect})`,
        updatedAt,
      },
    }).returning().get()
    return { ok: true, progress: saved }
  })

  app.post('/api/events', authenticated, async (request, reply) => {
    const input = eventInput.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_event' })
    const userId = request.user!.id
    const { stageId, lessonId, version, correct, activityType, knowledgeIds, ...event } = input.data
    const course = getCourse(appDb, stageId, version)
    if (!course?.lessons.some(lesson => lesson.id === lessonId)) return reply.code(404).send({ error: 'lesson_not_found' })
    if (!knowledgeIds.every(id => id.startsWith('word/') ? Object.hasOwn(course.words, id.slice(5)) : Object.hasOwn(course.kana, id))) {
      return reply.code(400).send({ error: 'invalid_knowledge' })
    }
    const createdAt = new Date().toISOString()
    db.transaction(tx => {
      const written = tx.insert(studyEvents).values({ ...event, stageId, lessonId, activityType, correct, knowledgeIds, userId, createdAt }).onConflictDoNothing().run()
      if (!written.changes) return
      if (correct && knowledgeIds.length && ['trace', 'word'].includes(activityType)) {
        tx.insert(userKnowledge).values(knowledgeIds.map(knowledgeId => ({ userId, stageId, knowledgeId, learnedAt: createdAt })))
          .onConflictDoNothing().run()
      }
      tx.insert(checkins).values({ userId, day: today() }).onConflictDoNothing().run()
      tx.update(users).set({ lastSeenAt: createdAt }).where(eq(users.id, userId)).run()
    })
    return { ok: true }
  })
}
