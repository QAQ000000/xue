import strokeSource from '../../docs/stroke-data.js?raw'
import type { Course, Lesson } from '../shared/course'
import { hasStandalonePronunciation } from '../shared/pronunciation'

export const strokePaths: Record<string, string[]> = JSON.parse(strokeSource.slice(strokeSource.indexOf('const strokeData =') + 'const strokeData ='.length)).paths

const baseGlyphs = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもや ゆ よらりるれろわ   をん'
const readings = 'a i u e o ka ki ku ke ko sa shi su se so ta chi tsu te to na ni nu ne no ha hi fu he ho ma mi mu me mo ya - yu - yo ra ri ru re ro wa - - - wo n'.split(' ')
export const chart = [...baseGlyphs].map((glyph, index) => ({ glyph, reading: readings[index] }))

export type Step =
  | { kind: 'trace'; key: string; supplement?: boolean }
  | { kind: 'word'; key: string; supplement?: boolean }
  | { kind: 'sentence'; key: string }
  | { kind: 'listen' | 'read' | 'beat'; target: string; options: string[]; word?: string; prompt?: string; retry?: boolean }
  | { kind: 'pair'; keys: string[] }
  | { kind: 'input'; key: string; strictRomaji?: boolean }

export type Attempt = {
  id: string
  supplement?: boolean
  steps: Step[]
  index: number
  independent: number
  assisted: number
  missed: string[]
  selected: string | null
  hint: boolean
  written: boolean
  matched: string[]
  typed: string
}

export function lessonCards(lesson: Lesson) {
  return lesson.activities.flatMap(activity => activity.type === 'teachTrace' ? activity.items : [])
}

export function supplementSteps(course: Course, lesson: Lesson, knownKeys: string[]) {
  return buildSteps(course, lesson, knownKeys).flatMap((step): Step[] => {
    if (step.kind === 'word') return [{ ...step, supplement: true }]
    if (step.kind === 'trace' && !knownKeys.includes(step.key)) return [{ ...step, supplement: true }]
    return []
  })
}

export function buildSteps(course: Course, lesson: Lesson, knownKeys: string[]) {
  const steps: Step[] = []
  const known = new Set(knownKeys)
  function introduce(keys: string[]) {
    for (const key of keys) {
      if (known.has(key)) continue
      steps.push({ kind: 'trace', key, supplement: true })
      known.add(key)
    }
  }
  function introduceWord(key: string) {
    const glyphs = new Set([...course.words[key].reading, ...course.words[key].input, ...course.words[key].display])
    introduce(Object.entries(course.kana).flatMap(([id, [glyph]]) => glyphs.has(glyph) ? [id] : []))
    if (known.has(`word/${key}`)) return
    steps.push({ kind: 'word', key })
    known.add(`word/${key}`)
  }
  for (const activity of lesson.activities) {
    if (activity.type === 'teachTrace') {
      for (const key of activity.items) {
        steps.push({ kind: 'trace', key })
        known.add(key)
      }
    } else if (activity.type === 'word') {
      introduceWord(activity.word)
      introduce(activity.choices)
      steps.push({ kind: 'beat', target: activity.answer, options: activity.choices, word: activity.word, prompt: activity.prompt })
    } else if (activity.type === 'sentence') {
      const glyphs = new Set(activity.text)
      introduce(Object.entries(course.kana).flatMap(([id, [glyph]]) => glyphs.has(glyph) ? [id] : []))
      steps.push({ kind: 'sentence', key: activity.id })
    } else if (activity.type !== 'summary') {
      for (const [kind, target, ...options] of activity.questions) {
        introduce(options)
        steps.push({ kind, target, options })
      }
      if (activity.optionalInput) {
        const keys = lessonCards(lesson).filter(key => known.has(key) && hasStandalonePronunciation(course.kana[key][0]))
        for (let offset = 0; offset < keys.length; offset += 5) {
          const group = keys.slice(offset, offset + 5)
          if (group.length > 1) steps.push({ kind: 'pair', keys: group })
        }
        introduceWord(activity.optionalInput)
        steps.push({ kind: 'input', key: activity.optionalInput, strictRomaji: activity.strictRomaji })
      }
    }
  }
  return steps
}

export function isQuiz(step: Step): step is Extract<Step, { target: string }> {
  return 'target' in step
}
