import { z } from 'zod'

export const stableId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const title = z.string().trim().min(1).max(120)
const glyph = z.string().regex(/^[ぁ-ゖァ-ヺー一-鿿々]$/u)
const japanese = z.string().regex(/^[ぁ-ゖァ-ヺー一-鿿々]+$/u)
const kanaCard = z.tuple([glyph, z.string().regex(/^[a-z][a-z-]{0,11}$/)])
const word = z.object({ display: japanese, reading: japanese, input: japanese, zh: title }).strict()
const question = z.tuple([z.enum(['listen', 'read']), stableId, stableId, stableId]).rest(stableId)
const seconds = z.number().int().positive().max(3600)
const questionActivity = z.object({
  type: z.enum(['review', 'practice', 'challenge']),
  seconds, questions: z.array(question).min(1).max(100),
  optionalInput: stableId.optional(),
  strictRomaji: z.boolean().optional(),
}).strict().refine(activity => activity.strictRomaji === undefined || !!activity.optionalInput)
const activity = z.union([
  z.object({ type: z.literal('teachTrace'), seconds, items: z.array(stableId).min(1).max(20) }).strict(),
  questionActivity,
  z.object({ type: z.literal('word'), seconds, word: stableId, prompt: title, answer: stableId, choices: z.array(stableId).min(2).max(12), answerIndex: z.number().int().nonnegative().optional() }).strict(),
  z.object({
    type: z.literal('sentence'), id: stableId, seconds,
    text: z.string().min(1).max(240).regex(/^[ぁ-ゖァ-ヺー一-鿿々、。？！・ ]+$/u), zh: title,
  }).strict(),
  z.object({ type: z.literal('summary'), seconds }).strict(),
])
export const lessonSchema = z.object({
  id: stableId, title, requires: z.array(stableId).max(100), activities: z.array(activity).min(1).max(100),
}).strict()
export const strokeSchema = z.object({
  paths: z.array(z.string().max(9000).regex(/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/)).min(1).max(40),
}).strict()
export const knowledgeSchema = z.object({ kana: z.record(stableId, kanaCard), words: z.record(stableId, word) }).strict()
export const manifestSchema = z.object({
  schemaVersion: z.literal(1), courseId: stableId, gradeId: stableId, stageId: stableId,
  version: z.number().int().min(1).max(2_147_483_647), title,
  minutesPerLesson: z.number().int().min(1).max(60).optional(),
  knowledge: z.string().regex(/^knowledge\/[a-z0-9_-]+\.json$/),
  lessons: z.array(z.string().regex(/^lessons\/[a-z0-9_-]+\.json$/)).min(1).max(200),
  assets: z.record(z.string().regex(/^(sound|trace|word|sentence|image)\/[a-z0-9_-]+$/), z.string().regex(/^(audio|images|strokes)\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/)).default({}),
}).strict()

export type CourseManifest = z.infer<typeof manifestSchema>
export type Lesson = z.infer<typeof lessonSchema>
export type CourseKnowledge = z.infer<typeof knowledgeSchema>
export type Course = CourseKnowledge & { courseId: string; version: number; lessons: Lesson[]; assets: Record<string, string> }

export function taughtCards(lesson: Lesson) {
  return lesson.activities.flatMap(activity => activity.type === 'teachTrace' ? activity.items : [])
}

export function lessonWords(lesson: Lesson) {
  return [...new Set(lesson.activities.flatMap(activity => {
    if (activity.type === 'word') return [activity.word]
    return 'optionalInput' in activity && activity.optionalInput ? [activity.optionalInput] : []
  }))]
}
