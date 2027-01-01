import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { createDb } = await tsImport('../server/src/db.ts', import.meta.url)
const { newRun, nextQuestion, recordOutcome, recordPair, restoreStudyRun } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const { studyQuestions, restoreLegacy } = await tsImport('../src/learn/study-questions.ts', import.meta.url)

const scope = 'lesson:hiragana:h01'
const read = { kind: 'read', target: 'a', options: ['a', 'i'] }
const lesson = steps => newRun(studyQuestions(steps, 'hiragana', 'h01', 0), 'lesson')

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-score-'))
  const app = await createApp({ dataDir })
  const { sqlite } = createDb(dataDir)
  t.after(async () => {
    sqlite.close()
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  const account = await app.inject({ method: 'POST', url: '/api/auth/register',
    payload: { username: 'score_learner', password: 'study-test-password', nickname: '成绩' } })
  assert.equal(account.statusCode, 201)
  const headers = { cookie: account.headers['set-cookie'].split(';')[0] }
  let revision = 0
  const submit = (session, extra = {}) => app.inject({ method: 'PUT', url: '/api/study/session', headers,
    payload: { scope, revision, session, mutationId: 'save-' + revision, complete: session.finished, ...extra } })
  const save = async (session, extra) => {
    const response = await submit(session, extra)
    assert.equal(response.statusCode, 200, response.body)
    revision = response.json().revision
    return revision
  }
  const reject = async (session, extra) => {
    const response = await submit(session, extra)
    assert.equal(response.statusCode, 400, response.body)
    assert.equal(response.json().error, 'invalid_study_score')
  }
  const progress = async () => (await app.inject({ url: '/api/progress', headers })).json().lessons
  return { sqlite, save, reject, progress }
}

test('invalid lesson totals roll back the final event, progress, knowledge, mistakes and mutation', async t => {
  const { sqlite, save, reject, progress } = await fixture(t)
  const run = lesson([{ kind: 'trace', key: 'a' }])
  const event = recordOutcome(run, 'incorrect')
  nextQuestion(run)
  for (const invalid of [
    { firstCorrect: 2, firstWrong: 0 }, { firstCorrect: 1, firstWrong: 1 }, { assessed: 2 },
    { pairActivities: 1, pairAssessed: 2 }, { firstCorrect: 1, firstWrong: 0 }, { firstWrong: 0 },
  ]) {
    await reject({ ...run, stats: { ...run.stats, ...invalid } }, { event })
  }
  await reject({ ...run, total: 2 }, { event })
  await reject({ ...run, exercisesCompleted: 2 }, { event })
  await reject({ ...run, reappearances: 1 }, { event })
  await reject({ ...run, cursor: undefined }, { event })
  await reject(run)
  const wrongScore = { ...run, stats: { ...run.stats, firstCorrect: 2, firstWrong: 0 } }
  await reject(wrongScore, { event: { ...event, outcome: 'correct' } })
  await reject({ ...wrongScore, format: undefined, cursor: undefined })
  for (const table of ['study_attempt_events', 'study_mistakes', 'study_mutations', 'study_attempt_sessions',
    'lesson_progress', 'checkins', 'user_knowledge']) {
    assert.equal(sqlite.prepare('SELECT COUNT(*) FROM ' + table).pluck().get(), 0, table)
  }
  assert.equal(await save(run, { event }), 1)
  assert.equal(await save(run, { revision: 0, mutationId: 'save-0', event }), 1)
  assert.equal(sqlite.prepare('SELECT COUNT(*) FROM study_attempt_events').pluck().get(), 1)
  assert.equal((await progress())[0].independentCorrect, 0)
})

test('lesson scoring uses first pair items and excludes teaching, hints, retries and reappearances from independent successes', async t => {
  const { save, reject, progress } = await fixture(t)
  const run = lesson([read, { kind: 'pair', keys: ['a', 'i'] }, { kind: 'word', key: 'home' },
    { kind: 'input', key: 'home' }, read, read])
  const answer = async (outcome, details) => {
    const event = recordOutcome(run, outcome, details)
    nextQuestion(run)
    await save(run, { event })
  }
  await answer('incorrect')
  for (const [key, choice] of [['a', 'i'], ['a', 'a'], ['i', 'i']]) {
    run.pairChoice = key
    const event = recordPair(run, choice, key => key)
    nextQuestion(run)
    await save(run, { pairEvents: [event] })
  }
  await answer('introduced')
  await answer('retry_available', { reason: 'spelling' })
  await answer('acceptable')
  await answer('hint')
  await answer('hint_correct')
  assert.equal(run.queue[run.cursor].placement, 'reappearance')
  await answer('correct')
  const event = recordOutcome(run, 'correct')
  nextQuestion(run)
  assert.equal(run.finished, true)
  assert.equal(run.stats.assessed, 5)
  assert.equal(run.stats.firstCorrect, 2)
  assert.equal(run.stats.firstWrong, 3)
  assert.deepEqual(run.stats.pairs, { total: 2, firstCorrect: 1, firstWrong: 1, retryCorrect: 1 })
  for (const invalid of [
    { firstCorrect: 3, firstWrong: 2 }, { firstCorrect: 1 }, { assessed: 4 },
    { retryCorrect: 3 }, { immediateRetryCorrect: 0 }, { reappearanceCorrect: 0 },
    { pairAssessed: 3, pairs: { ...run.stats.pairs, total: 3 } },
    { pairs: { ...run.stats.pairs, firstCorrect: 0 } },
    { pairs: { ...run.stats.pairs, retryCorrect: 0 } },
  ]) {
    await reject({ ...run, stats: { ...run.stats, ...invalid } }, { event })
  }
  assert.deepEqual(await progress(), [])
  await save(run, { event })
  const [result] = await progress()
  assert.equal(result.independentCorrect, 2)
  assert.equal(result.assistedCorrect, 1)
})

test('a resumed lesson can combine an older whole-group pair score with individually scored new pairs', async t => {
  const { save, reject, progress } = await fixture(t)
  const pair = { kind: 'pair', keys: ['a', 'i'] }
  const run = lesson([pair, pair])
  await save(run)
  for (const [key, choice] of [['a', 'i'], ['a', 'a'], ['i', 'i']]) {
    run.pairChoice = key
    const event = recordPair(run, choice, key => key)
    if (run.feedback) {
      // This checkpoint predates pairActivities. One mismatch made the entire group wrong.
      delete run.stats.pairAssessed
      delete run.stats.pairActivities
      run.stats.firstCorrect = 0
    }
    nextQuestion(run)
    await save(run, { pairEvents: [event] })
  }
  for (const key of ['a', 'i']) {
    run.pairChoice = key
    const event = recordPair(run, key, key => key)
    nextQuestion(run)
    if (run.finished) {
      assert.equal(run.stats.pairs.total, 4)
      assert.equal(run.stats.pairAssessed, 2)
      await reject({ ...run, stats: { ...run.stats, firstCorrect: 3, firstWrong: 0 } }, { pairEvents: [event] })
    }
    await save(run, { pairEvents: [event] })
  }
  assert.equal((await progress())[0].independentCorrect, 2)
})

test('legacy retry rounds and aggregate-only checkpoints retain scores without inventing extra answers', async t => {
  const { save, reject, progress } = await fixture(t)
  const previous = { ...lesson([read]), format: undefined, round: 1, transition: true }
  previous.stats = { ...previous.stats, assessed: 2, firstCorrect: 1, firstWrong: 1 }
  await save(previous, { event: { question: previous.queue[0], outcome: 'incorrect', instanceId: '0-0', round: 0 } })
  const resumed = restoreStudyRun(previous)
  assert.equal(resumed.finished, true)
  await reject({ ...resumed, stats: { ...resumed.stats, assessed: 3, firstCorrect: 2 } })
  await save(resumed)
  assert.equal((await progress())[0].independentCorrect, 1)

  const old = restoreLegacy({ steps: [read, read, read], index: 2, independent: 1, assisted: 1 }, 'hiragana', 'h01', 0)
  const event = recordOutcome(old, 'correct')
  nextQuestion(old)
  await save(old, { restart: true, event })
  const [result] = await progress()
  assert.equal(result.independentCorrect, 2)
  assert.equal(result.assistedCorrect, 1)
})

test('a pre-migration trace correction with no retry flag stays a first mistake on resume', async t => {
  const { sqlite, save, reject, progress } = await fixture(t)
  const old = { ...lesson([{ kind: 'trace', key: 'a' }, read]), format: undefined, round: 0 }
  await save(old, { event: recordOutcome(old, 'trace_failed') })
  const corrected = recordOutcome(old, 'correct')
  delete old.stats.immediateRetryCorrect
  nextQuestion(old)
  await save(old, { event: corrected })
  assert.deepEqual(sqlite.prepare('SELECT immediate_retry FROM study_attempt_events').pluck().all(), [null, null])
  const resumed = restoreStudyRun(old)
  const event = recordOutcome(resumed, 'correct')
  nextQuestion(resumed)
  await reject({ ...resumed, stats: { ...resumed.stats, firstCorrect: 2, firstWrong: 0 } }, { event })
  await save(resumed, { event })
  assert.equal((await progress())[0].independentCorrect, 1)
})
