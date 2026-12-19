import type { StudyQuestion } from '../shared/study'
import type { Course } from '../shared/course'
import type { Attempt, Step } from './model'
import { newRun } from './study-run'

export function studyQuestions(steps: Step[], stageId: string, lessonId: string, version: number): StudyQuestion[] {
  const counts = new Map<string, number>()
  return steps.map(step => {
    const identity = 'target' in step ? (step.word ?? step.target)
      : step.kind === 'pair' ? [...step.keys].sort().join('+') : step.key
    const base = [lessonId, step.kind, identity].join(':')
    const count = (counts.get(base) ?? 0) + 1
    counts.set(base, count)
    const knowledgeIds = 'target' in step ? (step.word ? ['word/' + step.word, step.target] : [step.target])
      : step.kind === 'pair' ? step.keys : [step.kind === 'trace' ? step.key : 'word/' + step.key]
    return { ...step, id: base + ':' + count, stageId, lessonId, version, knowledgeIds }
  })
}

export function restoreLegacy(legacy: Attempt, stageId: string, lessonId: string, version: number) {
  const questions = studyQuestions(legacy.steps, stageId, lessonId, version)
  const run = newRun(questions, 'lesson', legacy.supplement)
  run.cursor = Math.min(legacy.index, questions.length - 1)
  run.typed = legacy.typed
  run.hint = legacy.hint
  run.matched = legacy.matched
  run.stats.firstCorrect = legacy.independent
  run.stats.assessed = legacy.independent + legacy.assisted
  return run
}

export function readingInput(course: Course, key: string) {
  const glyphs = new Map(Object.values(course.kana))
  return [...(course.words[key]?.input ?? '')].map(glyph => glyphs.get(glyph) ?? glyph).join('')
}

export function expectedAnswer(question: StudyQuestion, course: Course) {
  if (question.kind === 'input') return readingInput(course, question.key!)
  if (question.kind === 'pair') return question.keys?.map(key => course.kana[key].join(' · ')).join('，')
  if (question.kind === 'trace') return course.kana[question.key!]?.[0]
  if (question.target) return question.kind === 'read' ? course.kana[question.target]?.[1] : course.kana[question.target]?.[0]
}

export const kindLabel = {
  trace: '手写描摹', word: '单词教学', listen: '听音选字', read: '看字选读音',
  beat: '单词拼读', pair: '假名配对', input: '罗马字拼写',
} as const
