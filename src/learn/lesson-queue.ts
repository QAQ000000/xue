import type { Course, Lesson } from '../shared/course'
import { knowledgeBeforeLesson, leadingReviews, matchesReview, validReviewQuestion, validWarmupQuestion } from '../shared/review'
import type { StudyQuestion } from '../shared/study'
import { api } from './api'

export function adaptReappearance(question: StudyQuestion, wrongChoice: string | undefined, course: Course, known: ReadonlySet<string>) {
  if ((question.kind !== 'listen' && question.kind !== 'read') || !question.target || !wrongChoice ||
    question.target === wrongChoice || !question.options?.includes(wrongChoice) || question.options.length < 3) return question
  const variant = { ...question, options: question.options.filter(key => key === question.target || key === wrongChoice) }
  return validReviewQuestion(variant, course, known) ? variant : question
}

export async function addLessonWarmup(
  questions: StudyQuestion[], course: Course, lesson: Lesson, stageId: string, known: string[],
) {
  const learned = knowledgeBeforeLesson(course, lesson.id, new Set(known))
  if (!learned.size) return questions

  const reviews = leadingReviews(lesson)
  const maxReuse = Math.min(3, reviews.length, questions.length)
  let reuse = 0
  while (reuse < maxReuse && matchesReview(questions[reuse], reviews[reuse]) &&
    validWarmupQuestion(questions[reuse], course, learned)) reuse++
  const limit = reviews.length ? reuse : 3
  if (!limit) return questions

  const params = new URLSearchParams({ stageId, lessonId: lesson.id, version: String(course.version), slots: String(limit) })
  const { questions: selected } = await api<{ questions: StudyQuestion[] }>('/api/study/warmup?' + params)
    .catch(() => ({ questions: [] }))
  // Prefer replacing an authored review of the same knowledge and skill when available.
  const original = questions.slice(0, reuse)
  const replaced = new Set<number>()
  const focus = (question: StudyQuestion) => [question.kind, ...question.knowledgeIds].join('/')
  const remaining = questions.slice(reuse)
  const retainedFocus = new Set(remaining.map(focus))
  const additions = selected.filter(question => !retainedFocus.has(focus(question)))
  for (const question of additions) {
    const match = original.findIndex((item, index) => !replaced.has(index) && focus(item) === focus(question))
    if (match !== -1) replaced.add(match)
  }
  for (let index = 0; replaced.size < Math.min(reuse, additions.length); index++) replaced.add(index)
  return [
    ...additions,
    ...original.filter((_, index) => !replaced.has(index)).map(item => ({ ...item, placement: 'warmup' as const })),
    ...remaining,
  ]
}
