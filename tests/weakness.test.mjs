import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { selectWeakness, selectWarmup } = await tsImport('../server/src/weakness.ts', import.meta.url)
const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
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

test('activity outcomes give repaired input and handwriting less weight while repeated pair and reappearance errors stay bounded', () => {
  const firstInput = { ...base, id: 'input:corrected', kind: 'input', key: 'unknown', knowledgeIds: ['word/unknown'] }
  const firstTrace = trace('me')
  const pairing = { ...base, id: 'pair:item:nu', kind: 'pair', target: 'nu', keys: ['nu'],
    options: ['nu', 'me'], knowledgeIds: ['nu'] }
  const graded = (q, outcome, instanceId, immediateRetry = false, round = 0) => ({
    ...observation(q, outcome, today, round), attemptId: 'lesson-a', instanceId, immediateRetry,
  })
  const light = [
    graded(firstInput, 'acceptable', '0-1', true), graded(firstInput, 'retry_available', '0-1'),
    graded(firstTrace, 'correct', '0-2', true), graded(firstTrace, 'retry_available', '0-2'),
    graded(pairing, 'correct', '0-3-pair-0-2', true),
    graded(pairing, 'incorrect', '0-3-pair-0-1', true), graded(pairing, 'incorrect', '0-3-pair-0-0'),
  ]
  // Give the unchanged wrong and reappearance cases comparable daily observation counts.
  const repeat = trace('ka')
  const wrong = trace('ki')
  const severe = [graded(repeat, 'incorrect', '1-6', false, 1), graded(wrong, 'incorrect', '0-5')]
  const extraPairErrors = Array.from({ length: 30 }, (_, i) => graded(pairing, 'incorrect', '0-3-pair-0-' + (i + 3), true))
  const selectedFirst = (samples, rand) => selectWeakness(samples, context([...Object.keys(glyphs), 'word/unknown'], () => rand))[0]?.id
  const firstChoiceShares = samples => {
    const counts = new Map()
    for (let i = 0; i < 500; i++) {
      const id = selectedFirst(samples, (i + .5) / 500)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }
  const lightShares = firstChoiceShares(light.slice(0, 4))
  assert.ok(lightShares.get(firstTrace.id) > lightShares.get(firstInput.id))
  const severeShares = firstChoiceShares([...severe, ...light])
  assert.deepEqual(severeShares, firstChoiceShares([...severe, ...light, ...extraPairErrors]))
  assert.ok(severeShares.get(repeat.id) > severeShares.get(wrong.id))
  assert.ok(severeShares.get(wrong.id) > severeShares.get(pairing.id))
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

test('an individual pairing error selects just that target and records its actual reading as a confusion', () => {
  const pairing = { ...base, id: 'pair:item:nu', kind: 'pair', target: 'nu', keys: ['nu'],
    options: ['nu', 'me'], knowledgeIds: ['nu'] }
  const output = selectWeakness([
    observation(pairing, 'incorrect', today, 0, 'me'),
    { ...observation(pairing, 'correct', today, 0, 'nu'), immediateRetry: true },
    observation(question('listen', 'nu'), 'correct'),
  ], context())
  const review = output.find(item => item.kind === 'pair')
  assert.deepEqual(review, { ...pairing, options: ['me', 'nu'] })
  assert.deepEqual(new Set(output.find(item => item.kind === 'listen').options), new Set(['nu', 'me']))
  assert.deepEqual(selectWeakness([observation(pairing, 'incorrect', today, 0, 'me')], context(['nu'])), [])
})

const teaching = (id, items) => ({ id, activities: [{ type: 'teachTrace', items }] })
const warmupCourse = {
  ...course, version: 1,
  lessons: [teaching('h01', ['a', 'du', 'ka']), teaching('h02', ['nu', 'me']), teaching('h03', ['ki'])],
}

test('warmup prioritizes recent mistakes from the preceding lesson, caps the batch, and excludes recent correct-only history', () => {
  const previous = { ...trace('nu'), lessonId: 'h02' }
  const inputs = [
    observation(trace('ka'), 'incorrect', days[0]),
    observation(trace('a'), 'correct', '2026-12-01'),
    observation({ ...trace('me'), lessonId: 'h02' }, 'correct'),
    observation(previous, 'skipped'),
    observation(question('listen', 'a'), 'incorrect', days[0]),
  ]
  const pick = (items, lesson, slots = 3) => selectWarmup(items, context(), 'hiragana', warmupCourse, lesson, slots)
  assert.deepEqual(pick(inputs, 'h01'), [])
  assert.deepEqual(pick([], 'h03'), [])
  assert.deepEqual(pick(inputs.filter(item => item.outcome === 'correct' && item.day === today), 'h03'), [])
  assert.deepEqual(pick(inputs, 'h03', 1), [{ ...previous, placement: 'warmup' }])
  const selected = pick(inputs, 'h03', 10)
  assert.equal(selected.length, 3)
  assert.equal(new Set(selected.map(item => item.id)).size, 3)
  assert.ok(selected.every(item => item.placement === 'warmup' && item.version === 1))
})

test('warmup restricts every target, word, distractor and confusion to known, earlier, pronounceable content', () => {
  const valid = question('listen', 'a', ['a', 'ka'])
  const pairing = { ...base, id: 'pair', kind: 'pair', keys: ['a', 'nu'], knowledgeIds: ['a', 'nu'] }
  const inputs = [
    observation({ ...valid, lessonId: 'h02' }, 'incorrect'),
    observation({ ...valid, stageId: 'katakana' }, 'incorrect'),
    observation({ ...valid, id: 'with-unknown', target: 'ka', options: ['ka', 'nu'] }, 'incorrect'),
    observation(question('listen', 'du', ['a', 'du']), 'incorrect'),
    observation(question('listen', 'ki', ['a', 'ki']), 'incorrect'),
    observation({ ...base, id: 'input', kind: 'input', key: 'unknown', knowledgeIds: ['word/unknown'] }, 'incorrect'),
    observation(pairing, 'incorrect', today, 0, 'a→nu'),
    observation(valid, 'incorrect', today, 0, 'nu'),
  ]
  const selected = selectWarmup(inputs, context([...Object.keys(glyphs), 'word/unknown']), 'hiragana', warmupCourse, 'h02', 3)
  assert.deepEqual(selected.map(item => item.id), [valid.id])
  assert.deepEqual(new Set(selected[0].options), new Set(['a', 'ka']))
  assert.deepEqual(selectWarmup(inputs, context(['a']), 'hiragana', warmupCourse, 'h02', 3), [])
})

test('warmup reuses prior lesson evidence in a pinned update only when referenced content still matches', () => {
  const previous = { ...question('listen', 'a'), version: 0 }
  const incorrect = observation(previous, 'incorrect')
  const reused = selectWarmup([incorrect], context(), 'hiragana', warmupCourse, 'h02', 1)
  assert.equal(reused[0].id, previous.id)
  assert.equal(reused[0].version, warmupCourse.version)
  const changed = { ...warmupCourse, kana: { ...glyphs, ka: ['か', 'ka-alt'] } }
  assert.deepEqual(selectWarmup([incorrect], context(), 'hiragana', changed, 'h02', 1), [])
  assert.deepEqual(selectWarmup([observation({ ...previous, version: 2 }, 'incorrect')], context(), 'hiragana', warmupCourse, 'h02', 1), [])
  assert.equal(selectWeakness([observation({ ...previous, placement: 'warmup' }, 'correct')], context())[0].placement, undefined)
})

test('warmup checks a repeated snapshot once per request and preserves outcomes across days', () => {
  const previous = { ...question('listen', 'a'), version: 0 }
  const history = [observation(previous, 'correct'), observation(previous, 'incorrect', days[0])]
  let lookups = 0
  const ctx = { ...context(), course: () => { lookups++; return course } }
  const pick = items => selectWarmup(items, ctx, 'hiragana', warmupCourse, 'h03', 1)
  const selected = pick(history)
  assert.deepEqual(selected, [{ ...previous, options: ['ka', 'a'], version: 1, placement: 'warmup' }])
  assert.equal(lookups, 1)
  assert.equal(previous.version, 0)
  assert.deepEqual(pick(history.map(item => structuredClone(item))), selected)
  assert.deepEqual(pick(history.slice(0, 1)), [])
  assert.deepEqual(selectWarmup(history, context(['a']), 'hiragana', warmupCourse, 'h03', 1), [])
})

test('warmup API validates requests and returns only the account’s taught history for the requested lesson', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-warmup-'))
  const app = await createApp({ dataDir, studyDate: () => new Date(today + 'T12:00:00Z') })
  try {
    const query = '/api/study/warmup?stageId=hiragana&version=0'
    const request = query + '&lessonId=h02&slots=1'
    assert.equal((await app.inject({ url: request })).statusCode, 401)
    async function register(username) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/register',
        payload: { username, nickname: '热身测试', password: 'warmup-test-password' } })
      assert.equal(res.statusCode, 201, res.body)
      return { cookie: res.headers['set-cookie'].split(';')[0] }
    }

    const headers = await register('warmup_primary')
    const other = await register('warmup_secondary')
    const stat = { firstCorrect: 0, firstWrong: 0, hints: 0, retryCorrect: 0, revealed: 0, skipped: 0, assessed: 0, pending: 0 }
    const items = [trace('a'), trace('e'), question('listen', 'e', ['a', 'e'])].map(item => ({ ...item, version: 0 }))
    const send = (entry, index, outcome) => app.inject({ method: 'PUT', url: '/api/study/session', headers, payload: {
      scope: 'lesson:hiragana:h01', revision: index, mutationId: 'warmup-test-' + index,
      session: { id: 'warmup-test', source: 'lesson', queue: items, stats: stat },
      event: { instanceId: String(index), question: entry, outcome, round: 0 },
    } })
    assert.equal((await send(items[0], 0, 'correct')).statusCode, 200)
    assert.equal((await send(items[1], 1, 'correct')).statusCode, 200)
    assert.equal((await send(items[2], 2, 'incorrect')).statusCode, 200)
    // A newer snapshot of the same ID uses a distractor the learner hasn't studied yet.
    assert.equal((await send({ ...items[2], options: ['e', 'i'] }, 3, 'incorrect')).statusCode, 200)

    const response = await app.inject({ url: request, headers })
    assert.equal(response.statusCode, 200, response.body)
    const [picked] = response.json().questions
    assert.equal(response.json().questions.length, 1)
    assert.equal(picked.id, items[2].id)
    assert.deepEqual(new Set(picked.options), new Set(['a', 'e']))
    assert.equal(picked.lessonId, 'h01')
    assert.equal(picked.version, 0)
    assert.equal(picked.placement, 'warmup')
    assert.deepEqual((await app.inject({ url: request, headers: other })).json(), { questions: [] })
    assert.deepEqual((await app.inject({ url: query + '&lessonId=h01&slots=1', headers })).json(), { questions: [] })
    assert.equal((await app.inject({ url: query + '&lessonId=h02&slots=4', headers })).statusCode, 400)
    assert.equal((await app.inject({ url: request.replace('version=0', 'version=100'), headers })).statusCode, 404)
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
