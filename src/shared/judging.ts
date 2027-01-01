import type { Course } from './course.js'
import { HANDWRITING_MIN_COVERAGE, HANDWRITING_PASS } from './handwriting.js'
import type { StudyErrorReason } from './study.js'

export type GradingResult = {
  outcome: 'correct' | 'acceptable' | 'retry_available' | 'incorrect' | 'invalid'
  reason?: StudyErrorReason
}

export function isCorrectChoice(selected: string | null, answer: string) {
  return selected === answer
}

export function validChoices(answer: string, choices: string[]) {
  return choices.length >= 2 && new Set(choices).size === choices.length && choices.some(choice => isCorrectChoice(choice, answer))
}

export function gradeChoice(kind: 'listen' | 'read' | 'beat' | 'pair', selected: string, expected: string): GradingResult {
  if (!selected) return { outcome: 'invalid' }
  if (isCorrectChoice(selected, expected)) return { outcome: 'correct' }
  const reasons = { listen: 'sound_confusion', read: 'glyph_confusion', beat: 'choice_wrong', pair: 'pair_mismatch' } as const
  return { outcome: 'incorrect', reason: reasons[kind] }
}

export function gradeTrace(score: number, coverage: number | undefined, retried = false): GradingResult {
  if (!Number.isFinite(score) || score < 0 || score > 100) return { outcome: 'invalid' }
  if (score >= HANDWRITING_PASS) return { outcome: 'correct' }
  return {
    outcome: retried ? 'incorrect' : 'retry_available',
    reason: coverage !== undefined && coverage < HANDWRITING_MIN_COVERAGE ? 'trace_coverage' : 'trace_similarity',
  }
}

export const romanInputLimit = 128

export function readingInputTokens(course: Course, key: string) {
  const glyphs = new Map(Object.values(course.kana))
  return [...(course.words[key]?.input ?? '')].map(glyph => glyphs.get(glyph) ?? glyph)
}

export function normalizeRomanInput(value: string) {
  return value.trim().replace(/[Ａ-Ｚａ-ｚ－＇]/gu, letter => letter.normalize('NFKC')).toLowerCase()
}

// These aliases are enabled only for the corresponding kana in input-method practice.
const inputAliases: Record<string, string[]> = {
  し: ['shi', 'si'], ち: ['chi', 'ti'], つ: ['tsu', 'tu'], ふ: ['fu', 'hu'],
}

// Kana transliterations used to recognize a specific reading error. The course still supplies the accepted answer.
const readingRows = [
  ['あいうえお', 'a i u e o'], ['かきくけこ', 'ka ki ku ke ko'], ['さしすせそ', 'sa shi su se so'],
  ['たちつてと', 'ta chi tsu te to'], ['なにぬねの', 'na ni nu ne no'], ['はひふへほ', 'ha hi fu he ho'],
  ['まみむめも', 'ma mi mu me mo'], ['やゆよ', 'ya yu yo'], ['らりるれろ', 'ra ri ru re ro'],
  ['わをん', 'wa wo n'], ['がぎぐげご', 'ga gi gu ge go'], ['ざじずぜぞ', 'za ji zu ze zo'],
  ['だぢづでど', 'da di du de do'], ['ばびぶべぼ', 'ba bi bu be bo'], ['ぱぴぷぺぽ', 'pa pi pu pe po'],
  ['ゃゅょ', 'xya xyu xyo'],
]
const readings = new Map(readingRows.flatMap(([glyphs, row]) => row.split(' ').map((reading, index) => [glyphs[index], reading] as const)))
const voiceGroup = ['かが', 'きぎ', 'くぐ', 'けげ', 'こご', 'さざ', 'しじ', 'すず', 'せぜ', 'そぞ',
  'ただ', 'ちぢ', 'つづ', 'てで', 'とど', 'はばぱ', 'ひびぴ', 'ふぶぷ', 'へべぺ', 'ほぼぽ']
const vowel = /[aeiou]$/u
const smallY = /[ゃゅょ]/u
const vowelKana: Record<string, string> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' }

function contractedReading(onset: string, yReading: string) {
  return onset + (/^(sh|ch|j)$/u.test(onset) ? yReading.slice(1) : yReading)
}

// Map kana to roman segments, retaining a segment for each written kana.
function inputTokens(glyphs: string[], expected: string, supplied?: string[]) {
  if (supplied?.length === glyphs.length && supplied.join('') === expected) return supplied
  if (glyphs.length === 1) return [expected]
  const tokens = glyphs.map(glyph => readings.get(glyph) ?? '')
  if (tokens.every(Boolean) && tokens.join('') === expected) return tokens
  for (const [index, glyph] of glyphs.entries()) {
    if (glyph === 'っ') {
      const onset = tokens[index + 1]?.[0]
      if (onset && !vowel.test(onset)) tokens[index] = onset === 'c' ? 't' : onset
    }
    if (glyph === 'ー' && index > 0) tokens[index] = tokens[index - 1].match(vowel)?.[0] ?? ''
    if (smallY.test(glyph) && index > 0 && tokens[index - 1].endsWith('i')) {
      const onset = tokens[index - 1].slice(0, -1)
      tokens[index - 1] = onset
      tokens[index] = contractedReading(onset, tokens[index].slice(1)).slice(onset.length)
    }
  }
  return tokens.every(Boolean) && tokens.join('') === expected ? tokens : undefined
}

function inputForms(glyphs: string[], tokens: string[], strict: boolean) {
  return tokens.map((token, index) => {
    const aliases = inputAliases[glyphs[index]]
    return !strict && aliases?.includes(token) ? aliases : [token]
  })
}

function matchesForms(answer: string, forms: string[][], allowPrefix = false) {
  let positions = new Set([0])
  for (const options of forms) {
    if (allowPrefix && [...positions].some(index => options.some(option => option.startsWith(answer.slice(index))))) return true
    positions = new Set([...positions].flatMap(index =>
      options.filter(option => answer.startsWith(option, index)).map(option => index + option.length)),
    )
    if (!positions.size) return false
  }
  return positions.has(answer.length)
}

function readingError(answer: string, glyphs: string[], tokens: string[], forms: string[][]): StudyErrorReason | undefined {
  const reasons = new Set<StudyErrorReason>()
  function compare(reason: StudyErrorReason, index: number, removed: number, variant: string) {
    if (matchesForms(answer, [...forms.slice(0, index), [variant], ...forms.slice(index + removed)])) reasons.add(reason)
  }
  for (const [index, glyph] of glyphs.entries()) {
    const before = tokens[index - 1]?.match(vowel)?.[0]
    const onset = tokens[index][0]
    if (glyph === 'っ') compare('gemination', index, 1, '')
    else if (before && /^[kgsztdfbpjc]$/u.test(onset)) compare('gemination', index, 0, onset === 'c' ? 't' : onset)
    if (glyph === 'ー' || (before && (glyph === vowelKana[before] || `${before}${glyph}` === 'oう' || `${before}${glyph}` === 'eい'))) {
      compare('long_vowel', index, 1, '')
    }
    const endVowel = tokens[index].match(vowel)?.[0]
    if (endVowel) compare('long_vowel', index + 1, 0, endVowel)
    if (smallY.test(glyph) && index > 0) {
      const fullKana = readings.get(glyphs[index - 1])
      const yReading = readings.get(glyph)?.slice(1)
      if (fullKana && yReading) compare('contracted_sound', index - 1, 2, fullKana + yReading)
    }
    if (/^[ゆやよ]$/u.test(glyph) && before === 'i') {
      const previous = tokens[index - 1].slice(0, -1)
      if (previous && /^(k|g|sh|j|ch|n|h|b|p|m|r)$/u.test(previous)) {
        compare('contracted_sound', index - 1, 2, contractedReading(previous, tokens[index]))
      }
    }
    const full = readings.get(glyph)
    const group = voiceGroup.find(group => group.includes(glyph))
    if (group && tokens[index] === full) {
      for (const other of group) if (other !== glyph) compare('voicing', index, 1, readings.get(other)!)
    }
  }
  return reasons.size === 1 ? reasons.values().next().value : undefined
}

function nearSpelling(answer: string, expected: string): StudyErrorReason | undefined {
  let index = 0
  while (index < expected.length && answer[index] === expected[index]) index++
  const remainder = answer.slice(index)
  const target = expected.slice(index)
  if (remainder.length + 1 === target.length && remainder === target.slice(1)) return 'missing_character'
  if (remainder.length === target.length + 1 && remainder.slice(1) === target) return 'extra_character'
  if (target.length > 1 && remainder === target[1] + target[0] + target.slice(2)) return 'character_order'
  if (remainder.length === target.length && remainder.slice(1) === target.slice(1)) return 'spelling'
}

export function judgeInput({ answer, expected, kana, tokens, strict = false, retried = false, reappearance = false, composing = false }: {
  answer: string; expected: string; kana?: string; tokens?: string[]; strict?: boolean;
  retried?: boolean; reappearance?: boolean; composing?: boolean
}): GradingResult {
  const entered = normalizeRomanInput(answer)
  if (composing || !/^[a-z][a-z'-]*$/u.test(entered) || !expected) return { outcome: 'invalid' }
  if (entered === expected) return { outcome: entered === answer ? 'correct' : 'acceptable' }
  const glyphs = [...(kana ?? '')].map(glyph => /[ァ-ヶ]/u.test(glyph) ? String.fromCharCode(glyph.charCodeAt(0) - 0x60) : glyph)
  const aligned = inputTokens(glyphs, expected, tokens)
  const forms = aligned ? inputForms(glyphs, aligned, strict) : [[expected]]
  if (matchesForms(entered, forms)) return { outcome: 'acceptable' }
  const reading = aligned && readingError(entered, glyphs, aligned, forms)
  if (!reading && !retried && !reappearance && matchesForms(entered, forms, true)) return { outcome: 'invalid' }
  const reason = reading ?? nearSpelling(entered, expected)
  return { outcome: reason && !retried && !reappearance ? 'retry_available' : 'incorrect', reason: reason ?? 'spelling' }
}
