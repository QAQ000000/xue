import type { StudyQuestion } from './study.js'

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
