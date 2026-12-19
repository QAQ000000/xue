import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  nickname: text('nickname').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['user', 'admin'] }).notNull().default('user'),
  disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
})

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
}, table => [index('sessions_user').on(table.userId), index('sessions_expiry').on(table.expiresAt)])

export const courseGrades = sqliteTable('course_grades', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  position: integer('position').notNull(),
})

export const courseStages = sqliteTable('course_stages', {
  id: text('id').primaryKey(),
  gradeId: text('grade_id').notNull().references(() => courseGrades.id),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  packagePath: text('package_path'),
  version: integer('version').notNull().default(0),
  lessonCount: integer('lesson_count').notNull().default(0),
  importedAt: text('imported_at'),
}, table => [uniqueIndex('stage_name_in_grade').on(table.gradeId, table.name)])

export const lessonProgress = sqliteTable('lesson_progress', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => users.id),
  stageId: text('stage_id').notNull().references(() => courseStages.id),
  lessonId: text('lesson_id').notNull(),
  completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
  currentActivity: integer('current_activity').notNull().default(0),
  independentCorrect: integer('independent_correct').notNull().default(0),
  assistedCorrect: integer('assisted_correct').notNull().default(0),
  version: integer('version').notNull().default(0),
  session: text('session', { mode: 'json' }).$type<Record<string, unknown>>(),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('lesson_progress_user_stage_lesson').on(table.userId, table.stageId, table.lessonId)])

export const studyEvents = sqliteTable('study_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  eventId: text('event_id'),
  userId: integer('user_id').notNull().references(() => users.id),
  stageId: text('stage_id').notNull().references(() => courseStages.id),
  lessonId: text('lesson_id').notNull(),
  activityType: text('activity_type').notNull(),
  correct: integer('correct', { mode: 'boolean' }).notNull(),
  usedHint: integer('used_hint', { mode: 'boolean' }).notNull().default(false),
  knowledgeIds: text('knowledge_ids', { mode: 'json' }).$type<string[]>().notNull(),
  createdAt: text('created_at').notNull(),
}, table => [uniqueIndex('study_events_user_event').on(table.userId, table.eventId)])

export const userKnowledge = sqliteTable('user_knowledge', {
  userId: integer('user_id').notNull().references(() => users.id),
  stageId: text('stage_id').notNull().references(() => courseStages.id),
  knowledgeId: text('knowledge_id').notNull(),
  learnedAt: text('learned_at').notNull(),
}, table => [uniqueIndex('user_knowledge_user_stage_knowledge').on(table.userId, table.stageId, table.knowledgeId)])

export const checkins = sqliteTable('checkins', {
  userId: integer('user_id').notNull().references(() => users.id),
  day: text('day').notNull(),
}, table => [uniqueIndex('checkins_user_day').on(table.userId, table.day)])
