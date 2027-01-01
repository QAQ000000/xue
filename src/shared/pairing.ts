import { taughtCards, type Course, type Lesson } from './course.js'
import { hasStandalonePronunciation } from './pronunciation.js'
import type { StudyQuestion } from './study.js'

export function inputPairGroups(course: Course, lesson: Lesson, known: ReadonlySet<string>) {
  const keys = taughtCards(lesson).filter(key => known.has(key) && hasStandalonePronunciation(course.kana[key][0]))
  const groups: string[][] = []
  for (let offset = 0; offset < keys.length; offset += 5) {
    const group = keys.slice(offset, offset + 5)
    if (group.length > 1) groups.push(group)
  }
  return groups
}

export function pairOptions(question: StudyQuestion) {
  return question.options ?? [...question.keys ?? []].reverse()
}

export function pairItem(question: StudyQuestion, target: string): StudyQuestion {
  if (question.target === target) return question
  return {
    ...question, id: question.id + ':item:' + target, target,
    knowledgeIds: [target], keys: [target], options: pairOptions(question),
  }
}
