import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { gradeChoice, gradeTrace, judgeInput } = await tsImport('../src/shared/judging.ts', import.meta.url)

test('roman input accepts explicitly allowed kana spellings and orthogonal formatting', () => {
  for (const [kana, expected, answer] of [
    ['すし', 'sushi', 'susi'], ['ち', 'chi', 'ti'], ['ツキ', 'tsuki', 'tuki'], ['ふね', 'fune', 'hune'],
    ['いえ', 'ie', '  Ｉｅ　'],
  ]) {
    assert.deepEqual(judgeInput({ kana, expected, answer }), { outcome: 'acceptable' })
    assert.deepEqual(judgeInput({ kana, expected, answer: expected.toUpperCase(), strict: true }), { outcome: 'acceptable' })
  }
  assert.deepEqual(judgeInput({ expected: 'ie', answer: 'ie' }), { outcome: 'correct' })
  assert.notEqual(judgeInput({ kana: 'し', expected: 'shi', answer: 'si', strict: true }).outcome, 'acceptable')
  assert.notEqual(judgeInput({ kana: 'ぢ', expected: 'di', answer: 'ji' }).outcome, 'acceptable')
  assert.notEqual(judgeInput({ kana: 'すうし', expected: 'suushi', answer: 'susi' }).outcome, 'acceptable')
})

test('unsubmitted edits, composing text and legal prefixes are not scored', () => {
  for (const answer of ['', ' ', 'su', 'sus', 'つ', 'su5']) {
    assert.deepEqual(judgeInput({ kana: 'すし', expected: 'sushi', answer }), { outcome: 'invalid' })
  }
  const draft = { kana: 'すし', expected: 'sushi', answer: 'sushi' }
  assert.deepEqual(judgeInput({ ...draft, composing: true }), { outcome: 'invalid' })
  assert.deepEqual(judgeInput(draft), { outcome: 'correct' })
})

test('single-edit corrections get one retry; reappearances and unrelated answers are formal errors', () => {
  for (const [answer, reason] of [
    ['sh', 'missing_character'], ['sahi', 'extra_character'], ['sih', 'character_order'], ['sho', 'spelling'],
  ]) {
    const input = { expected: 'shi', answer }
    // A still-valid prefix can be finished without consuming the retry.
    const first = answer === 'sh' ? { outcome: 'invalid' } : { outcome: 'retry_available', reason }
    assert.deepEqual(judgeInput(input), first)
    assert.deepEqual(judgeInput({ ...input, retried: true }), { outcome: 'incorrect', reason })
    assert.deepEqual(judgeInput({ ...input, reappearance: true }), { outcome: 'incorrect', reason })
  }
  assert.deepEqual(judgeInput({ expected: 'shi', answer: 'si' }), { outcome: 'retry_available', reason: 'missing_character' })
  assert.deepEqual(judgeInput({ expected: 'shi', answer: 'shi', retried: true }), { outcome: 'correct' })
  assert.deepEqual(judgeInput({ expected: 'shi', answer: 'ku' }), { outcome: 'incorrect', reason: 'spelling' })
})

test('Japanese sound distinctions are recognized separately from permissive formats', () => {
  for (const [kana, expected, answer, reason, tokens] of [
    ['がっこう', 'gakkou', 'gakou', 'gemination'],
    ['がこう', 'gakou', 'gakkou', 'gemination'],
    ['がっこう', 'gaxtsukou', 'gakou', 'gemination', ['ga', 'xtsu', 'ko', 'u']],
    ['おばあさん', 'obaasan', 'obasan', 'long_vowel'],
    ['おばさん', 'obasan', 'obaasan', 'long_vowel'],
    ['コーヒー', 'koohii', 'kohii', 'long_vowel'],
    ['きょう', 'kyou', 'kiyou', 'contracted_sound'],
    ['きよう', 'kiyou', 'kyou', 'contracted_sound'],
    ['きょう', 'kixyou', 'kiyou', 'contracted_sound', ['ki', 'xyo', 'u']],
    ['かぎ', 'kagi', 'kaki', 'voicing'],
    ['かき', 'kaki', 'kagi', 'voicing'],
    ['ぱ', 'pa', 'ha', 'voicing'],
  ]) {
    const input = { kana, expected, answer, tokens }
    assert.deepEqual(judgeInput(input), { outcome: 'retry_available', reason }, `${kana}: ${answer}`)
    assert.deepEqual(judgeInput({ ...input, retried: true }), { outcome: 'incorrect', reason })
  }
})

test('choice and tracing use their own retry rules and reasons', () => {
  assert.deepEqual(gradeChoice('read', 'a', 'o'), { outcome: 'incorrect', reason: 'glyph_confusion' })
  assert.deepEqual(gradeChoice('listen', 'a', 'o'), { outcome: 'incorrect', reason: 'sound_confusion' })
  assert.deepEqual(gradeChoice('beat', 'a', 'o'), { outcome: 'incorrect', reason: 'choice_wrong' })
  assert.deepEqual(gradeChoice('pair', 'a', 'o'), { outcome: 'incorrect', reason: 'pair_mismatch' })
  assert.deepEqual(gradeChoice('pair', 'a', 'a'), { outcome: 'correct' })
  assert.deepEqual(gradeTrace(70, .8), { outcome: 'correct' })
  assert.deepEqual(gradeTrace(69, .8), { outcome: 'retry_available', reason: 'trace_similarity' })
  assert.deepEqual(gradeTrace(49, .5, true), { outcome: 'incorrect', reason: 'trace_coverage' })
  assert.deepEqual(gradeTrace(NaN, undefined), { outcome: 'invalid' })
})
