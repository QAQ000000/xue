import type { StudyQuestion } from '../shared/study'
import type { Course } from '../shared/course'
import type { Attempt, Step } from './model'
import { newRun, recordOutcome, restoreStudyRun } from './study-run'

export function studyQuestions(steps: Step[], stageId: string, lessonId: string, version: number): StudyQuestion[] {
  const counts = new Map<string, number>()
  return steps.map(step => {
    const identity = 'target' in step ? (step.word ?? step.target)
      : step.kind === 'pair' ? [...step.keys].sort().join('+') : step.key
    const base = [lessonId, step.kind, identity].join(':')
    const count = (counts.get(base) ?? 0) + 1
    counts.set(base, count)
    const knowledgeIds = 'target' in step ? (step.word ? ['word/' + step.word, step.target] : [step.target])
      : step.kind === 'pair' ? step.keys : step.kind === 'sentence' ? [] : [step.kind === 'trace' ? step.key : 'word/' + step.key]
    return { ...step, id: base + ':' + count, stageId, lessonId, version, knowledgeIds }
  })
}

export function restoreLegacy(legacy: Attempt, stageId: string, lessonId: string, version: number, replay = false) {
  const original = legacy.steps.filter(step => !('retry' in step && step.retry))
  const questions = studyQuestions(original, stageId, lessonId, version)
  const remainingRetries = legacy.steps.slice(Math.max(original.length, legacy.index)).flatMap(step => {
    if (!('target' in step && step.retry)) return []
    const match = questions.find(item => item.kind === step.kind && item.target === step.target && item.word === step.word)
    return match ? [match] : []
  })
  const fresh = newRun(questions, 'lesson', { supplement: legacy.supplement })
  const run = restoreStudyRun({
    ...fresh,
    format: undefined,
    round: Number(legacy.index >= questions.length),
    cursor: Math.max(0, Math.min(legacy.index, questions.length)),
    nextQueue: [...new Map(remainingRetries.map(item => [item.id, item])).values()],
    typed: legacy.typed ?? '',
    hint: Boolean(legacy.hint),
    matched: legacy.matched ?? [],
    // The previous format only stored aggregate assisted scores, so no past outcomes are inferred.
    stats: { ...fresh.stats, firstCorrect: legacy.independent, assessed: legacy.independent + legacy.assisted,
      legacyAssisted: legacy.assisted },
  }, replay)
  if (!run.finished && legacy.selected) {
    const current = run.queue[run.cursor]
    if (current?.target && current.options?.includes(legacy.selected)) {
      const correct = current.target === legacy.selected
      recordOutcome(run, correct && !run.hint ? 'correct' : correct ? 'hint_correct' : 'incorrect', { answer: legacy.selected })
    }
  }
  return run
}

export function readingInputTokens(course: Course, key: string) {
  const glyphs = new Map(Object.values(course.kana))
  return [...(course.words[key]?.input ?? '')].map(glyph => glyphs.get(glyph) ?? glyph)
}

export function expectedAnswer(question: StudyQuestion, course: Course) {
  if (question.kind === 'input') return readingInputTokens(course, question.key!).join('')
  if (question.kind === 'pair') return question.keys?.map(key => course.kana[key].join(' · ')).join('，')
  if (question.kind === 'trace') return course.kana[question.key!]?.[0]
  if (question.target) return question.kind === 'read' ? course.kana[question.target]?.[1] : course.kana[question.target]?.[0]
}

export const kindLabel = {
  trace: '手写描摹', word: '单词教学', sentence: '例句教学', listen: '听音选字', read: '看字选读音',
  beat: '单词拼读', pair: '假名配对', input: '罗马字拼写',
} as const
