import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { abandonPairs, assessedItems, isLastQuestion, newRun, nextQuestion, progress, recordOutcome, recordPair, restoreStudyRun } =
  await tsImport('../src/learn/study-run.ts', import.meta.url)
const { restoreLegacy } = await tsImport('../src/learn/study-questions.ts', import.meta.url)
const { adaptReappearance } = await tsImport('../src/learn/lesson-queue.ts', import.meta.url)

const question = (id, kind = 'read') => ({
  id, stageId: 'hiragana', lessonId: 'h01', version: 2, kind, knowledgeIds: ['a'],
  ...(kind === 'read' ? { target: 'a', options: ['a', 'i', 'u'] } : { key: 'a' }),
})
const exercises = count => Array.from({ length: count }, (_, i) => question(String(i + 1)))
const answer = (run, outcome, details) => {
  const event = recordOutcome(run, outcome, details)
  nextQuestion(run, () => .999)
  return event
}
const current = run => run.queue[run.cursor]
const copy = value => JSON.parse(JSON.stringify(value))

test('a perfect pass completes directly with one fixed progress bar', () => {
  const run = newRun([question('intro', 'word'), ...exercises(10)], 'lesson')
  assert.deepEqual(progress(run), { value: 0, max: 11 })
  answer(run, 'introduced')
  for (let i = 1; i <= 10; i++) {
    assert.equal(isLastQuestion(run), i === 10)
    assert.deepEqual(progress(run), { value: i, max: 11 })
    answer(run, 'correct')
  }
  assert.equal(run.finished, true)
  assert.deepEqual(progress(run), { value: 11, max: 11 })
  assert.deepEqual(run.stats, { firstCorrect: 10, firstWrong: 0, hints: 0, retryCorrect: 0,
    reappearanceCorrect: 0, revealed: 0, skipped: 0, assessed: 10, pending: 0 })
})

test('mistakes reappear between original questions, with a stable ID and reordered choices', () => {
  const original = exercises(10)
  const run = newRun(original, 'lesson')
  const first = answer(run, 'incorrect', { answer: 'i', expected: 'a' })
  assert.equal(run.stats.pending, 1)
  assert.equal(run.queue.length, 10)
  assert.equal(current(run).id, '2')
  answer(run, 'correct')
  answer(run, 'correct')
  answer(run, 'correct')
  assert.deepEqual(progress(run), { value: 4, max: 10 })
  assert.equal(current(run).placement, 'reappearance')
  assert.equal(current(run).id, first.question.id)
  assert.deepEqual(current(run).options, ['i', 'u', 'a'])
  assert.equal(current(run).target, first.question.target)
  assert.deepEqual(original[0].options, ['a', 'i', 'u'])
  const repeat = answer(run, 'correct', { answer: 'a', expected: 'a' })
  assert.equal(repeat.round, 1)
  assert.notEqual(first.instanceId, repeat.instanceId)
  assert.deepEqual(progress(run), { value: 4, max: 10 })
  assert.equal(run.stats.assessed, 4)
  assert.equal(run.stats.firstCorrect, 3)
  assert.equal(run.stats.firstWrong, 1)
  assert.equal(run.stats.reappearanceCorrect, 1)
  assert.equal(run.stats.pending, 0)
  while (!run.finished) answer(run, 'correct')
  assert.equal(run.queue.length, 11)
  assert.equal(run.stats.assessed, 10)
  assert.equal(run.stats.firstCorrect, 9)
})

for (const [count, limit] of [[10, 2], [20, 4]]) {
  test(`all ${count} answers can be wrong and the lesson still ends after ${limit} reappearances`, () => {
    const run = newRun(exercises(count), 'lesson')
    let previous = -1
    let previousWasRepeat = false
    const answeredOriginals = []
    const repeated = new Set()
    for (let i = 0; i < count + limit; i++) {
      assert.equal(run.finished, false)
      const question = current(run)
      if (question.placement === 'reappearance') {
        assert.equal(previousWasRepeat, false)
        assert.equal(repeated.has(question.id), false)
        const gap = answeredOriginals.length - answeredOriginals.indexOf(question.id) - 1
        assert.ok(gap >= 3 && gap <= 5)
        repeated.add(question.id)
      } else {
        answeredOriginals.push(question.id)
      }
      previousWasRepeat = question.placement === 'reappearance'
      const { value, max } = progress(run)
      assert.ok(value >= previous && value < max)
      previous = value
      answer(run, 'incorrect')
    }
    assert.equal(run.finished, true)
    assert.equal(repeated.size, limit)
    assert.deepEqual(answeredOriginals, exercises(count).map(item => item.id))
    assert.deepEqual(progress(run), { value: count, max: count })
    assert.equal(run.stats.assessed, count)
    assert.equal(run.stats.firstWrong, count)
    assert.equal(run.stats.pending, count)
    assert.equal(run.stats.reappearanceCorrect, 0)
  })
}

test('teaching, revealed answers and skips leave the original exercise gap unfilled', () => {
  const run = newRun([
    ...exercises(2), question('word', 'word'), question('sentence', 'sentence'),
    question('3'), question('4'), question('5'), question('6'), question('7'),
  ], 'lesson')
  answer(run, 'incorrect')
  answer(run, 'revealed')
  answer(run, 'introduced')
  answer(run, 'introduced')
  answer(run, 'skipped')
  for (const id of ['4', '5', '6']) {
    assert.equal(current(run).id, id)
    answer(run, 'correct')
  }
  assert.equal(current(run).placement, 'reappearance')
  assert.equal(current(run).id, '1')
  answer(run, 'correct')
  assert.equal(isLastQuestion(run), true)
  answer(run, 'incorrect')
  assert.equal(run.finished, true)
  assert.deepEqual(run.pendingIds, ['2', '3', '7'])
  assert.equal(run.stats.assessed, 7)
})

test('teaching and initial warmup items do not increase the extra question allowance', () => {
  const warmup = { ...question('warmup'), lessonId: 'h00', placement: 'warmup' }
  const run = newRun([warmup, question('word', 'word'), question('sentence', 'sentence'), ...exercises(5)], 'lesson')
  assert.equal(run.reappearanceLimit, 1)
  answer(run, 'incorrect')
  answer(run, 'introduced')
  answer(run, 'introduced')
  while (!run.finished) answer(run, 'incorrect')
  assert.deepEqual(run.queue.filter(item => item.placement === 'reappearance').map(item => item.id), ['1'])
  assert.equal(run.stats.assessed, 5)
})

test('a late error naturally leads to the result with the original mistakes pending', () => {
  const run = newRun(exercises(10), 'lesson')
  for (let i = 0; i < 8; i++) answer(run, 'correct')
  answer(run, 'incorrect')
  assert.equal(isLastQuestion(run), true)
  answer(run, 'incorrect')
  assert.deepEqual(run.pendingIds, ['9', '10'])
  assert.equal(run.finished, true)
  assert.equal(run.reappearances, 0)
})

test('a persisted first mistake and a restored repeat retain their positions and instance IDs', () => {
  let run = newRun(exercises(10), 'lesson')
  recordOutcome(run, 'incorrect')
  run = restoreStudyRun(copy(run))
  nextQuestion(run)
  for (let i = 0; i < 3; i++) answer(run, 'correct')
  const repeated = current(run)
  run = restoreStudyRun(copy(run))
  assert.deepEqual(current(run), repeated)
  assert.equal(recordOutcome(run, 'incorrect').instanceId, '1-4')
  run = restoreStudyRun(copy(run))
  nextQuestion(run)
  while (!run.finished) answer(run, 'correct')
  assert.equal(run.reappearances, 1)
  assert.deepEqual(run.pendingIds, ['1'])
})

test('a trace has an immediate retry on both appearances and each still uses one instance ID', () => {
  let run = newRun([question('trace', 'trace'), ...exercises(5)], 'lesson')
  const first = recordOutcome(run, 'trace_failed', { score: 69 })
  assert.equal(run.lastTraceScore, 69)
  assert.equal(run.feedback, null)
  assert.equal(run.reappearanceCandidates.length, 0)
  assert.equal(run.stats.assessed, 0)
  run = restoreStudyRun(copy(run))
  const second = answer(run, 'trace_failed', { score: 10 })
  assert.equal(second.instanceId, first.instanceId)
  assert.equal(second.immediateRetry, true)
  for (let i = 0; i < 3; i++) answer(run, 'correct')
  assert.equal(current(run).placement, 'reappearance')
  const firstRepeat = recordOutcome(run, 'trace_failed', { score: 59 })
  assert.equal(run.feedback, null)
  assert.notEqual(firstRepeat.instanceId, first.instanceId)
  const secondRepeat = answer(run, 'trace_failed', { score: 57 })
  assert.equal(firstRepeat.instanceId, secondRepeat.instanceId)
  assert.equal(secondRepeat.immediateRetry, true)
  while (!run.finished) answer(run, 'correct')
  assert.equal(run.reappearances, 1)
  assert.equal(run.stats.firstCorrect, 5)
  assert.equal(run.stats.firstWrong, 1)
  assert.equal(run.stats.pending, 1)

  const recovery = newRun([question('trace', 'trace')], 'lesson')
  recordOutcome(recovery, 'trace_failed', { score: 69 })
  assert.equal(answer(recovery, 'correct', { score: 70 }).immediateRetry, true)
  assert.equal(recovery.stats.firstCorrect, 0)
  assert.equal(recovery.stats.retryCorrect, 1)
  assert.equal(recovery.stats.reappearanceCorrect, 0)
  assert.equal(recovery.stats.pending, 0)
})

test('legacy hints remain assisted and warmup outcomes never count towards original results', () => {
  const warmup = { ...question('old'), lessonId: 'h00', placement: 'warmup' }
  const run = newRun([warmup, ...exercises(5)], 'lesson')
  const event = answer(run, 'incorrect')
  assert.equal(event.question.placement, 'warmup')
  assert.equal(run.stats.assessed, 0)
  assert.equal(run.reappearanceLimit, 1)
  recordOutcome(run, 'hint')
  answer(run, 'hint_correct')
  for (let i = 0; i < 3; i++) answer(run, 'correct')
  assert.equal(current(run).id, '1')
  assert.equal(current(run).placement, 'reappearance')
  answer(run, 'correct')
  answer(run, 'correct')
  assert.equal(run.stats.assessed, 5)
  assert.equal(run.stats.firstCorrect, 4)
  assert.equal(run.stats.hints, 1)
})

for (const source of ['mistakes', 'weakness']) {
  test(`a ${source} batch ends after its selected questions`, () => {
    const run = newRun(exercises(10), source)
    for (let i = 0; i < 10; i++) answer(run, 'incorrect')
    assert.equal(run.finished, true)
    assert.equal(run.queue.length, 10)
    assert.equal(run.stats.assessed, 10)
    assert.equal(run.stats.pending, 10)
  })
}

function legacyRun(queue, overrides = {}) {
  const { format, total, exercisesCompleted, reappearanceLimit, reappearances, reappearanceCandidates, ...old } =
    newRun(queue, 'lesson')
  delete old.stats.reappearanceCorrect
  return { ...old, nextQueue: [], round: 0, transition: false, ...overrides }
}

test('replaying a completed lesson records mistakes and ends after its originals', () => {
  const originals = exercises(10)
  const run = newRun(originals, 'lesson', { replay: true })
  while (!run.finished) answer(run, 'incorrect')
  assert.equal(run.queue.length, originals.length)
  assert.equal(run.reappearanceLimit, 0)
  assert.equal(run.stats.firstWrong, originals.length)
  assert.equal(run.stats.pending, originals.length)
})

test('a replay already in progress keeps its feedback and clears future reappearance candidates', () => {
  const run = newRun(exercises(10), 'lesson')
  recordOutcome(run, 'incorrect')
  const replay = restoreStudyRun(copy(run), true)
  assert.equal(replay.cursor, run.cursor)
  assert.deepEqual(replay.feedback, run.feedback)
  assert.deepEqual(replay.pendingIds, run.pendingIds)
  assert.equal(replay.reappearanceLimit, 0)
  assert.deepEqual(replay.reappearanceCandidates, [])
  nextQuestion(replay)
  while (!replay.finished) answer(replay, 'correct')
  assert.equal(replay.queue.length, replay.total)
})

test('a v1 original queue keeps its feedback and does not recalculate first-pass results', () => {
  const questions = exercises(10)
  const legacy = legacyRun(questions, {
    cursor: 1, nextQueue: [questions[0], questions[1]],
    feedback: { question: questions[1], outcome: 'incorrect', round: 0, instanceId: '0-1' },
  })
  legacy.stats.firstWrong = legacy.stats.assessed = 2
  const run = restoreStudyRun(legacy)
  assert.equal(run.id, legacy.id)
  assert.equal(run.cursor, 1)
  assert.deepEqual(run.feedback, legacy.feedback)
  assert.equal(run.stats.firstWrong, 2)
  assert.equal(run.stats.assessed, 2)
  assert.deepEqual(run.pendingIds, ['1', '2'])
  nextQuestion(run)
  answer(run, 'correct')
  answer(run, 'correct')
  assert.equal(current(run).placement, 'reappearance')
  assert.equal(current(run).id, '1')
})

test('v1 transition and later retry rounds finish while retaining recorded results and unresolved questions', () => {
  const questions = exercises(12)
  const waiting = legacyRun(questions, { round: 1, transition: true, activeMs: 26_000 })
  const later = legacyRun(questions, {
    round: 3, cursor: 8, nextQueue: questions.slice(2, 7),
    feedback: { question: questions[8], outcome: 'correct', round: 3, instanceId: '3-8' },
  })
  for (const [legacy, expected] of [[waiting, questions], [later, [...questions.slice(9), ...questions.slice(2, 7)]]]) {
    legacy.stats.firstCorrect = 3
    legacy.stats.assessed = 14
    const run = restoreStudyRun(legacy)
    assert.equal(run.finished, true)
    assert.equal(run.cursor, run.queue.length)
    assert.equal(run.activeMs, legacy.activeMs)
    assert.equal(run.feedback, null)
    assert.equal(run.stats.firstCorrect, 3)
    assert.equal(run.stats.assessed, 14)
    assert.deepEqual(run.pendingIds, expected.map(item => item.id))
  }
})

test('v1 immediate handwriting retry stays on the original item', () => {
  const trace = question('trace', 'trace')
  const legacy = legacyRun([trace, ...exercises(5)], { failedTrace: 1, lastTraceScore: 33 })
  const run = restoreStudyRun(legacy)
  assert.equal(run.cursor, 0)
  assert.equal(run.failedTrace, 1)
  assert.equal(run.lastTraceScore, 33)
  const event = answer(run, 'trace_failed', { score: 20 })
  assert.equal(event.immediateRetry, true)
  assert.equal(event.instanceId, '0-0')
  assert.equal(run.stats.firstWrong, 1)
})

test('the oldest lesson remainder completes from its retry tail while preserving aggregate results', () => {
  const step = { kind: 'read', target: 'a', options: ['a', 'i', 'u'] }
  const run = restoreLegacy({
    steps: [step, { ...step, retry: true }], index: 1, independent: 0, assisted: 1,
  }, 'hiragana', 'h01', 1)
  assert.equal(run.finished, true)
  assert.equal(run.stats.assessed, 1)
  assert.equal(run.stats.firstCorrect, 0)
  assert.deepEqual(run.pendingIds, ['h01:read:a:1'])
})

test('an input correction preserves its first result and never schedules a reappearance', () => {
  let run = newRun([question('input', 'input'), ...exercises(5)], 'lesson')
  run.typed = 'ixe'
  const soft = recordOutcome(run, 'retry_available', { answer: run.typed, reason: 'extra_character' })
  assert.equal(run.feedback, null)
  assert.equal(run.stats.pending, 0)
  run = restoreStudyRun(copy(run))
  assert.equal(run.typed, 'ixe')
  assert.equal(run.inputRetryReason, 'extra_character')
  const corrected = answer(run, 'acceptable', { answer: 'IE' })
  assert.equal(corrected.instanceId, soft.instanceId)
  assert.equal(corrected.immediateRetry, true)
  assert.equal(run.stats.firstCorrect, 0)
  assert.equal(run.stats.firstWrong, 1)
  assert.equal(run.stats.immediateRetryCorrect, 1)
  assert.equal(run.inputRetried, undefined)
  assert.deepEqual(run.reappearanceCandidates, [])
})

test('reappearance persists a unique contrast with the actual learned confusion', () => {
  const course = { kana: { a: ['あ', 'a'], i: ['い', 'i'], u: ['う', 'u'], same: ['ア', 'a'] } }
  const known = new Set(['a', 'i'])
  let run = newRun(exercises(6), 'lesson')
  answer(run, 'incorrect', { answer: 'i' })
  run = restoreStudyRun(copy(run))
  for (let i = 0; i < 3; i++) {
    recordOutcome(run, 'correct')
    nextQuestion(run, () => .999, (question, wrong) => adaptReappearance(question, wrong, course, known))
  }
  assert.equal(current(run).id, '1')
  assert.equal(current(run).target, 'a')
  assert.deepEqual(current(run).options, ['i', 'a'])
  assert.deepEqual(restoreStudyRun(copy(run)).queue[run.cursor], current(run))
  assert.equal(adaptReappearance(run.queue[0], 'u', course, known), run.queue[0])
  const homophone = { ...run.queue[0], options: ['a', 'same', 'u'] }
  assert.equal(adaptReappearance(homophone, 'same', course, new Set(['a', 'same'])), homophone)
})

test('pair accuracy counts its items while progress and completed quantity count the activity once', () => {
  const pair = { ...question('pair', 'pair'), keys: ['a', 'i', 'u', 'e', 'o'] }
  const run = newRun([pair, ...exercises(5)], 'lesson')
  function match(target, selected) {
    run.pairChoice = target
    return recordPair(run, selected, key => key)
  }
  match('a', 'a')
  match('i', 'i')
  const wrong = match('u', 'o')
  assert.equal(wrong.reason, 'pair_mismatch')
  assert.equal(wrong.question.target, 'u')
  assert.equal(wrong.answer, 'o')
  assert.equal(run.feedback, null)
  assert.equal(match('u', 'o').immediateRetry, true)
  match('e', 'e')
  match('u', 'u')
  match('o', 'o')
  assert.equal(run.stats.assessed, 1)
  assert.equal(assessedItems(run.stats), 5)
  assert.equal(run.stats.firstCorrect, 4)
  assert.equal(run.stats.firstWrong, 1)
  assert.deepEqual(run.stats.pairs, { total: 5, firstCorrect: 4, firstWrong: 1, retryCorrect: 1 })
  assert.deepEqual(run.pendingIds, [wrong.question.id])
  assert.deepEqual(run.reappearanceCandidates, [])
  nextQuestion(run)
  assert.deepEqual(progress(run), { value: 1, max: 6 })
})

test('a legacy partial pair retains its matches without inferring missing first results', () => {
  const pair = { ...question('pair', 'pair'), keys: ['a', 'i', 'u'] }
  const run = restoreStudyRun(copy({ ...newRun([pair], 'lesson'), matched: ['a', 'i'] }))
  const entries = abandonPairs(run, 'skipped', key => key)
  assert.deepEqual(entries.map(entry => entry.question.target), ['u'])
  assert.equal(run.stats.assessed, 1)
  assert.equal(assessedItems(run.stats), 1)
  assert.equal(run.stats.firstCorrect, 0)
  assert.deepEqual(run.matched, ['a', 'i'])
})
