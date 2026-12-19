import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { selectWeakness } = await tsImport('../server/src/weakness.ts', import.meta.url)
const glyphs = { a: ['あ', 'a'], ka: ['か', 'ka'], ki: ['き', 'ki'], nu: ['ぬ', 'nu'], me: ['め', 'me'], du: ['づ', 'du'] }
const course = { kana: glyphs, words: { unknown: { display: 'かき', reading: 'かき', input: 'かき', zh: '柿子' } } }
const today = '2026-12-21'
const days = ['2026-12-18', '2026-12-19', '2026-12-20']
const base = { stageId: 'hiragana', lessonId: 'h01', version: 1 }
const trace = key => ({ ...base, id: 'trace:' + key, kind: 'trace', key, knowledgeIds: [key] })
const question = (kind, target, options = [target, 'ka']) => ({ ...base, id: kind + ':' + target, kind, target, options, knowledgeIds: [target] })
const observation = (question, outcome, day = today, round = 0, answer) => ({ question, outcome, day, round, answer })
const context = (known = Object.keys(glyphs), random = () => .1) => ({ known: () => new Set(known), today, course: () => course, random })

test('weakness limits answers and every distractor to taught material and returns an empty cold start', () => {
  const items = [
    observation(trace('ki'), 'correct'),
    observation(question('listen', 'a', ['a', 'ki']), 'incorrect'),
    observation(question('listen', 'du', ['du', 'ka']), 'incorrect'),
    observation({ ...base, id: 'input', kind: 'input', key: 'unknown', knowledgeIds: ['word/unknown'] }, 'incorrect'),
    observation(trace('ka'), 'trace_failed'),
  ]
  assert.deepEqual(selectWeakness([], context()), [])
  assert.deepEqual(selectWeakness(items, context(['a', 'ka', 'du'])).map(q => q.id), ['trace:ka'])
})

test('weighted weakness favors frequent errors over assisted correct and ignores retry repetitions', () => {
  const high = trace('nu')
  const moderate = trace('me')
  const history = days.flatMap(day => [observation(moderate, 'hint_correct', day), observation(high, 'incorrect', day)])
  const inflated = [...history, ...Array.from({ length: 40 }, () => observation(high, 'correct', today, 1))]
  let favored = 0
  for (let i = 0; i < 100; i++) {
    const ctx = context(undefined, () => (i + .5) / 100)
    const selected = selectWeakness(history, ctx)
    const withRetries = selectWeakness(inflated, ctx)
    assert.deepEqual(selected, withRetries)
    if (selected[0].id === high.id) favored++
  }
  assert.ok(favored > 50 && favored < 70, 'weighted share was ' + favored)
})

test('weakness groups by ability and injects an observed, learned confusion without changing answer ID', () => {
  const original = question('listen', 'nu', ['nu', 'a', 'ka'])
  const misidentified = question('listen', 'nu', ['nu', 'me', 'ki'])
  const samples = [
    observation(original, 'incorrect', today, 0, 'du'),
    observation(misidentified, 'incorrect', days[2], 0, 'me'),
    observation({ ...original, id: 'duplicate-in-another-lesson' }, 'correct', days[1]),
    observation(trace('nu'), 'correct', days[0]),
  ]
  const selected = selectWeakness(samples, context())
  assert.equal(selected.length, 2)
  const listening = selected.find(entry => entry.kind === 'listen')
  assert.equal(listening.id, original.id)
  assert.equal(listening.target, 'nu')
  assert.ok(listening.options.includes('me'))
  assert.ok(!listening.options.includes('du'))
})

test('weakness defaults to 10 different questions even when more eligible skills are available', () => {
  const cards = Object.fromEntries('あいうえおかきくけこさしすせそ'.split('').map((glyph, index) => [String(index), [glyph, String.fromCharCode(97 + index)]]))
  const inputs = Object.keys(cards).map(key => observation(trace(key), 'incorrect'))
  const selected = selectWeakness(inputs, { ...context(Object.keys(cards)), course: () => ({ kana: cards, words: {} }) })
  assert.equal(selected.length, 10)
  assert.equal(new Set(selected.map(item => item.id)).size, 10)
})

test('an observed pairing mistake can become a contrast in a previously assessed listening or reading question', () => {
  const pairing = { ...base, id: 'pair', kind: 'pair', keys: ['nu', 'me'], knowledgeIds: ['nu', 'me'] }
  const listening = question('listen', 'nu')
  const output = selectWeakness([observation(pairing, 'incorrect', today, 0, 'nu→me'), observation(listening, 'correct')], context())
  assert.deepEqual(new Set(output.find(item => item.kind === 'listen').options), new Set(['nu', 'me']))
})
