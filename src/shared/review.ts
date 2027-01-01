import { lessonWords, taughtCards, type Course, type Lesson } from './course.js'
import { hasStandalonePronunciation } from './pronunciation.js'
import type { StudyQuestion } from './study.js'

export function leadingReviews(lesson: Lesson) {
  const questions: [kind: 'listen' | 'read', target: string, ...options: string[]][] = []
  for (const activity of lesson.activities) {
    if (activity.type !== 'review') break
    questions.push(...activity.questions)
    if (activity.optionalInput) break
  }
  return questions
}

const readingReplacement = 'read-instead:'

// Keep the listening item's mistakes and mastery separate from its visual replacement.
export function replaceListening(question: StudyQuestion): StudyQuestion {
  if (question.kind !== 'listen') return question
  return { ...question, kind: 'read', id: readingReplacement + question.id }
}

export function matchesReview(question: StudyQuestion, [kind, target, ...options]: ReturnType<typeof leadingReviews>[number]) {
  const replaced = kind === 'listen' && question.kind === 'read' && question.id.startsWith(readingReplacement)
  return (question.kind === kind || replaced) && question.target === target &&
    question.options?.length === options.length && options.every(option => question.options?.includes(option))
}

function reviewCards(question: StudyQuestion) {
  return [
    ...(question.keys ?? []), ...(question.options ?? []), ...(question.target ? [question.target] : []),
    ...(question.kind === 'trace' && question.key ? [question.key] : []),
  ]
}

export function validReviewQuestion(question: StudyQuestion, course: Course, known: ReadonlySet<string>) {
  if (question.kind === 'word' || question.kind === 'sentence' || !question.knowledgeIds.length) return false
  if (question.kind === 'trace' && !question.key) return false
  if (question.kind === 'input' && !question.key) return false
  if (question.kind === 'beat' && !question.word) return false
  if (question.kind === 'pair' ? !question.keys : ['listen', 'read', 'beat'].includes(question.kind) &&
      (!question.target || !question.options?.includes(question.target))) return false
  const cards = reviewCards(question)
  if (cards.some(key => !course.kana[key] || !known.has(key))) return false
  if (question.kind === 'listen' || question.kind === 'read' || question.kind === 'pair') {
    if (!cards.every(key => hasStandalonePronunciation(course.kana[key][0]))) return false
    const alternatives = question.target && question.kind === 'pair' ? question.options ?? [] : question.keys ?? question.options ?? []
    if (alternatives.length < 2 || new Set(alternatives.map(key => course.kana[key][1])).size !== alternatives.length) return false
    if (question.kind === 'pair' && question.target &&
      (question.keys?.length !== 1 || question.keys[0] !== question.target || !alternatives.includes(question.target))) return false
    if (question.kind === 'pair' && question.options &&
      (question.options.length !== alternatives.length || !alternatives.every(key => question.options?.includes(key)))) return false
  }
  const wordKey = question.kind === 'input' ? question.key : question.word
  if (wordKey) {
    const word = course.words[wordKey]
    if (!word || !known.has('word/' + wordKey)) return false
    const learnedGlyphs = new Set(Object.entries(course.kana).filter(([key]) => known.has(key)).map(([, [glyph]]) => glyph))
    if ([...word.display + word.reading + word.input].some(glyph => !learnedGlyphs.has(glyph))) return false
  }
  return question.knowledgeIds.every(key => known.has(key))
}

export function validWarmupQuestion(question: StudyQuestion, course: Course, known: ReadonlySet<string>) {
  if (!validReviewQuestion(question, course, known)) return false
  if (question.kind !== 'trace') return true
  const glyph = course.kana[question.key!][0]
  if (hasStandalonePronunciation(glyph)) return true
  const origin = course.lessons.find(lesson => lesson.id === question.lessonId)
  return origin?.activities.some(activity =>
    activity.type === 'word' && known.has('word/' + activity.word) && course.words[activity.word]?.reading.includes(glyph)) ?? false
}

export function knowledgeBeforeLesson(course: Course, lessonId: string, known: ReadonlySet<string>) {
  const earlier = new Set<string>()
  for (const lesson of course.lessons) {
    if (lesson.id === lessonId) return earlier
    for (const key of taughtCards(lesson)) if (known.has(key)) earlier.add(key)
    for (const word of lessonWords(lesson)) {
      const key = 'word/' + word
      if (known.has(key)) earlier.add(key)
    }
  }
  return new Set<string>()
}

export function reviewContentMatches(question: StudyQuestion, previous: Course, current: Course) {
  for (const key of reviewCards(question)) {
    const before = previous.kana[key]
    const after = current.kana[key]
    if (!before || !after || before[0] !== after[0] || before[1] !== after[1]) return false
  }
  const wordKey = question.kind === 'input' ? question.key : question.word
  if (!wordKey) return true
  const before = previous.words[wordKey]
  const after = current.words[wordKey]
  return before && after && before.display === after.display && before.reading === after.reading && before.input === after.input && before.zh === after.zh
}
