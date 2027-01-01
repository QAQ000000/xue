import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { createDb } = await tsImport('../server/src/db.ts', import.meta.url)
const { newRun, nextQuestion, recordOutcome } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const { studyQuestions, restoreLegacy } = await tsImport('../src/learn/study-questions.ts', import.meta.url)

test('supplemental lessons teach new material without overwriting the original completion', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-supplement-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  let clock = new Date('2026-12-01T12:00:00Z')
  const app = await createApp({ dataDir, studyDate: () => clock })
  const { sqlite } = createDb(dataDir)
  try {
    const account = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'supplement_learner', password: 'study-test-password', nickname: '补学' } })
    assert.equal(account.statusCode, 201)
    const headers = { cookie: account.headers['set-cookie'].split(';')[0] }
    const call = (method, url, payload) => app.inject({ method, url, headers, payload })
    const progress = async () => (await call('GET', '/api/progress')).json()
    const scope = 'lesson:hiragana:h01'
    const save = (session, revision, mutationId, event, extra) => call('PUT', '/api/study/session',
      { scope, session, revision, mutationId, event, complete: session.finished, restart: true, ...extra })
    const run = (step, version, options) => newRun(studyQuestions([step], 'hiragana', 'h01', version), 'lesson', options)
    const finish = (session, outcome) => {
      const event = recordOutcome(session, outcome)
      nextQuestion(session)
      assert.equal(session.finished, true)
      return event
    }

    // A prerequisite taught inside a normal lesson can also carry a per-question supplement flag.
    const first = run({ kind: 'trace', key: 'a', supplement: true }, 0)
    const skipped = finish(first, 'skipped')
    const beforeCompletion = await save({ ...first, supplement: true }, 0, 'too-soon', skipped)
    assert.equal(beforeCompletion.statusCode, 400)
    assert.equal(beforeCompletion.json().error, 'invalid_study_supplement')
    assert.deepEqual((await progress()).lessons, [])
    assert.equal((await save(first, 0, 'first', skipped)).statusCode, 200)
    const original = (await progress()).lessons[0]
    assert.equal(original.independentCorrect, 0)
    assert.equal(original.version, 0)
    assert.equal(original.completed, true)

    const updated = (await call('GET', '/api/courses/hiragana')).json()
    updated.version = 1
    updated.kana.sa = ['さ', 'sa']
    updated.lessons[0].activities[0].items.push('sa')
    sqlite.prepare("INSERT INTO course_packages VALUES ('hiragana',1,'new','digest',?)").run(JSON.stringify(updated))
    sqlite.prepare("UPDATE course_stages SET version=1 WHERE id='hiragana'").run()
    clock = new Date('2026-12-02T12:00:00Z')
    const added = run({ kind: 'trace', key: 'sa', supplement: true }, 1, { supplement: true })
    assert.equal((await save(added, 1, 'resume-point')).statusCode, 200)
    const resumed = (await call('GET', '/api/study/session?scope=' + scope)).json().session
    assert.equal(resumed.supplement, true)
    const correct = finish(resumed, 'correct')
    assert.equal((await save({ ...resumed, supplement: 'yes' }, 2, 'bad-mode', correct)).statusCode, 400)
    assert.equal((await save({ ...resumed, supplement: false }, 2, 'changed-mode', correct)).statusCode, 409)
    assert.deepEqual((await progress()).knowledgeIds, ['a'])
    assert.equal((await save(resumed, 2, 'complete', correct)).statusCode, 200)
    assert.equal((await save(resumed, 2, 'complete', correct)).json().revision, 3)
    const after = await progress()
    assert.deepEqual(after.lessons, [original])
    assert.deepEqual(after.knowledgeIds.sort(), ['a', 'sa'])
    assert.deepEqual((await call('GET', '/api/me')).json().checkins, ['2026-12-02', '2026-12-01'])
    assert.deepEqual((await call('GET', '/api/study/pending')).json().activeLessons, [])
    assert.deepEqual(sqlite.prepare('SELECT source, version FROM study_attempt_events ORDER BY id').all(), [
      { source: 'lesson', version: 0 }, { source: 'supplement', version: 1 },
    ])
    const replay = run({ kind: 'trace', key: 'a' }, 1, { replay: true })
    const replayed = finish(replay, 'correct')
    assert.equal((await save(replay, 3, 'replay', replayed)).statusCode, 200)
    assert.equal((await progress()).lessons[0].independentCorrect, 1)

    // A migrated, word-only supplement must retire the legacy resume pointer and keep both scores.
    const session = { id: 'old-supplement', supplement: true, index: 0, independent: 0, assisted: 0,
      steps: [{ kind: 'word', key: 'station', supplement: true }] }
    const legacy = await call('PUT', '/api/progress/h02', { completed: true, independentCorrect: 10, assistedCorrect: 2, session, version: 0 })
    assert.equal(legacy.statusCode, 200)
    const old = legacy.json().progress
    const word = restoreLegacy(old.session, 'hiragana', 'h02', old.version)
    const entry = finish(word, 'introduced')
    assert.equal((await save(word, 0, 'legacy', entry, { scope: 'lesson:hiragana:h02' })).statusCode, 200)
    const migrated = await progress()
    assert.deepEqual(migrated.lessons.find(lesson => lesson.lessonId === 'h02'), { ...old, session: null })
    assert.ok(migrated.knowledgeIds.includes('word/station'))
  } finally {
    sqlite.close()
    await app.close()
  }
})

test('study migration preserves legacy data and records retries exactly once', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-study-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const old = createDb(dataDir)
  old.sqlite.prepare("INSERT INTO users VALUES (99,'legacy','原账号','test','user',0,'2022','2022')").run()
  old.sqlite.prepare("INSERT INTO lesson_progress (user_id,stage_id,lesson_id,completed,updated_at) VALUES (99,'hiragana','h01',1,'2022')").run()
  old.sqlite.prepare("INSERT INTO checkins VALUES (99,'2022-01-01')").run()
  old.sqlite.close()
  let clock = new Date('2026-12-01T12:00:00Z')
  const app = await createApp({ dataDir, studyDate: () => clock })
  try {
    const db = createDb(dataDir)
    assert.equal(db.sqlite.prepare('SELECT completed FROM lesson_progress WHERE user_id=99').pluck().get(), 1)
    assert.equal(db.sqlite.prepare('SELECT day FROM checkins WHERE user_id=99').pluck().get(), '2022-01-01')
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) FROM study_attempt_events WHERE user_id=99').pluck().get(), 0)
    db.sqlite.close()

    async function joinUser(username) {
      const account = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password:'study-test-password', nickname:'测试' } })
      assert.equal(account.statusCode, 201)
      return { cookie: account.headers['set-cookie'].split(';')[0] }
    }
    const headers = await joinUser('study_primary')
    const secondary = await joinUser('study_secondary')
    let revision = 0
    let number = 0
    const question = { id: 'listen:e:1', stageId:'hiragana', lessonId:'h01', version:0, kind:'listen', knowledgeIds:['e'], target:'e', options:['e','i'] }
    const scope = 'lesson:hiragana:h01'
    const snapshot = { id: 'lesson-example', source:'lesson', queue:[question], round:0, finished:false, stats: { firstCorrect:0, firstWrong:0, hints:0, retryCorrect:0, revealed:0, skipped:0, assessed:1, pending:0 } }
    const save = (payload, cookies = headers) => app.inject({ method:'PUT', url:'/api/study/session', headers:cookies, payload })
    const read = async (url, cookies = headers) => {
      const response = await app.inject({ url, headers:cookies })
      assert.equal(response.statusCode, 200)
      return response.json()
    }
    const failure = {scope, revision, mutationId:'first', session:snapshot, event:{question,outcome:'incorrect', round:0, instanceId:'first-q', answer:'i',expected:'e'}}
    const first = await save(failure)
    assert.equal(first.statusCode, 200, first.body)
    assert.equal((await save(failure)).json().revision,1)
    assert.equal((await save({...failure,mutationId:'different'})).statusCode,409)
    assert.equal((await read('/api/study/mistakes')).items[0].errors,1)
    assert.equal((await read('/api/study/mistakes',secondary)).total,0)
    revision = first.json().revision
    const timer = (activeMs, id = snapshot.id, cookies = headers) => app.inject({
      method: 'PATCH', url: '/api/study/session/time', headers: cookies, payload: { scope, id, activeMs },
    })
    assert.equal((await timer(18_000)).statusCode, 204)
    assert.equal((await timer(14_000)).statusCode, 204)
    assert.equal((await timer(140_000, 'previous-run')).statusCode, 204)
    assert.equal((await timer(140_000, snapshot.id, secondary)).statusCode, 204)
    assert.equal((await timer(-1)).statusCode, 400)
    const timed = await read('/api/study/session?scope=' + scope)
    assert.equal(timed.session.activeMs, 18_000)
    assert.equal(timed.revision, revision)

    const correct = (round, instanceId) => ({ question, outcome:'correct', round, instanceId,answer:'e',expected:'e' })
    const second = await save({scope,revision,mutationId:'retry',session:{...snapshot,round:1,activeMs:15_000},event:correct(1,'retried')})
    assert.equal(second.statusCode,200)
    assert.equal(second.json().session.activeMs, 18_000)
    assert.equal((await read('/api/study/session?scope='+scope)).session.round,1)
    const consolidated = (await read('/api/study/mistakes?status=consolidating')).items[0]
    assert.equal(consolidated.streak,0)
    const completed = await save({scope, revision:second.json().revision, mutationId:'complete', complete:true,
      session:{...snapshot,finished:true,stats:{...snapshot.stats,firstWrong:1,retryCorrect:1}}})
    assert.equal(completed.statusCode,200,completed.body)
    assert.equal((await timer(50_000)).statusCode, 204)
    assert.equal((await read('/api/study/session?scope=' + scope)).session.activeMs, 18_000)
    const progress = await read('/api/progress')
    assert.equal(progress.lessons[0].completed,true)
    assert.equal(progress.lessons[0].independentCorrect,0)
    const prefs = await app.inject({ method:'PATCH',url:'/api/study/preferences',headers,payload:{autoPronounce:false} })
    assert.equal(prefs.statusCode,200)
    assert.equal((await read('/api/study/preferences')).autoPronounce,false)

    let practiceRevision = 0
    const practice = async (outcome, day) => {
      if (day) clock = new Date(day + 'T12:00:00Z')
      const id = 'practice-' + ++number
      const response = await save({scope:'practice', revision:practiceRevision, mutationId:id, restart:true, complete:true,
        session:{...snapshot,id,source:'weakness',finished:true},event:{...correct(0,id),outcome}})
      assert.equal(response.statusCode,200,response.body)
      practiceRevision=response.json().revision
    }
    await practice('correct')
    await practice('correct')
    assert.equal((await read('/api/study/mistakes')).items[0].streak,1)
    assert.equal((await read('/api/me')).checkins.length,1)
    await practice('correct','2026-12-02')
    await practice('correct','2026-12-03')
    assert.equal((await read('/api/study/mistakes?status=mastered')).items[0].streak,3)
    await practice('incorrect')
    assert.equal((await read('/api/study/mistakes?status=pending')).items[0].errors,2)
    assert.deepEqual((await read('/api/study/pending')).lessons,{'hiragana/h01':1})
    assert.equal((await read('/api/me')).checkins.length,3)
  } finally {
    await app.close()
  }
})

test('migration from v4 retains attempt, mistake and session data without inventing error details', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-study-v4-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const initializer = await createApp({ dataDir })
  await initializer.close()
  const prior = createDb(dataDir)
  const priorSession = JSON.stringify({ id: 'prior-attempt', source: 'lesson', round: 2, transition: true })
  try {
    // Recreate the v4 schema in this empty fixture, then insert only fields the former version recorded.
    prior.sqlite.exec(`
      DROP INDEX study_attempt_events_soft_retry;
      DROP INDEX study_attempt_events_result;
      CREATE UNIQUE INDEX study_attempt_events_result ON study_attempt_events (user_id, attempt_id, instance_id)
        WHERE outcome NOT IN ('hint', 'trace_failed');
      ALTER TABLE study_attempt_events DROP COLUMN error_reason;
      ALTER TABLE study_mistakes DROP COLUMN last_error_reason;
      DELETE FROM app_migrations WHERE version=5;
      INSERT INTO users VALUES (99,'legacy-v4','原账号','test','user',0,'2026','2026');
      INSERT INTO study_attempt_events (user_id,scope,attempt_id,instance_id,stage_id,lesson_id,question_id,version,
        kind,source,outcome,round,question,score,created_at,day,immediate_retry)
        VALUES (99,'lesson:hiragana:h01','prior-attempt','2-1','hiragana','h01','trace:a',0,'trace','lesson',
        'trace_failed',2,'{}',44,'2026-12-01','2026-12-01',1);
      INSERT INTO study_mistakes (user_id,stage_id,lesson_id,question_id,question,failures,first_error_at,last_error_at)
        VALUES (99,'hiragana','h01','trace:a','{}',1,'2026-12-01','2026-12-01');
    `)
    prior.sqlite.prepare('INSERT INTO study_attempt_sessions VALUES (99,?,?,?)').run('lesson:hiragana:h01', 18, priorSession)
  } finally {
    prior.sqlite.close()
  }

  const updated = await createApp({ dataDir })
  try {
    const store = createDb(dataDir)
    try {
      assert.deepEqual(store.sqlite.prepare('SELECT version FROM app_migrations ORDER BY version').pluck().all(), [1, 2, 3, 4, 5])
      assert.deepEqual(store.sqlite.prepare('SELECT outcome,round,score,immediate_retry,error_reason FROM study_attempt_events').get(),
        { outcome: 'trace_failed', round: 2, score: 44, immediate_retry: 1, error_reason: null })
      assert.deepEqual(store.sqlite.prepare('SELECT failures,last_error_reason FROM study_mistakes').get(),
        { failures: 1, last_error_reason: null })
      assert.deepEqual(store.sqlite.prepare('SELECT revision,session FROM study_attempt_sessions').get(),
        { revision: 18, session: priorSession })
      assert.equal(store.sqlite.pragma('quick_check', { simple: true }), 'ok')
    } finally {
      store.sqlite.close()
    }
  } finally {
    await updated.close()
  }
})

test('warmup and handwriting attempts persist with their own source and keep new lesson scores intact', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-study-sources-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const app = await createApp({ dataDir })
  try {
    const account = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'warmup_records', password: 'study-test-password', nickname: '热身' } })
    assert.equal(account.statusCode, 201)
    const headers = { cookie: account.headers['set-cookie'].split(';')[0] }
    const call = (method, url, payload) => app.inject({ method, url, headers, payload })
    const previous = { id: 'h01:listen:e:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'listen', target: 'e', options: ['e', 'i'], knowledgeIds: ['e'], placement: 'warmup' }
    const trace = { id: 'h02:trace:ka:1', stageId: 'hiragana', lessonId: 'h02', version: 0,
      kind: 'trace', key: 'ka', knowledgeIds: ['ka'] }
    const run = newRun([previous, trace], 'lesson')
    const studyScope = 'lesson:hiragana:h02'
    let revision = 0
    const write = (mutationId, event, override = {}) => call('PUT', '/api/study/session', {
      scope: studyScope, revision, mutationId, session: run, complete: run.finished, event, ...override,
    })
    const save = async (name, event) => {
      const response = await write(name, event)
      assert.equal(response.statusCode, 200, response.body)
      revision = response.json().revision
    }
    assert.equal((await write('before-teaching')).statusCode, 400)
    const learned = await call('POST', '/api/events', { stageId: 'hiragana', lessonId: 'h01', activityType: 'trace',
      version: 0, eventId: 'learn-old-glyphs', knowledgeIds: ['e', 'i'], correct: true })
    assert.equal(learned.statusCode, 200, learned.body)
    await save('start')
    const error = recordOutcome(run, 'incorrect', { answer: 'i', expected: 'え' })
    await save('warmup-wrong', error)
    assert.equal((await write('warmup-wrong', error, { revision: revision - 1 })).json().revision, revision)
    assert.equal(run.stats.assessed, 0)
    assert.equal(run.reappearanceCandidates.length, 0)
    nextQuestion(run)
    const firstFailure = recordOutcome(run, 'trace_failed', { score: 30 })
    await save('trace-failure', firstFailure)
    await save('duplicate-trace-failure', firstFailure)
    const retry = recordOutcome(run, 'trace_failed', { score: 40 })
    await save('trace-retry', retry)
    nextQuestion(run)
    await save('complete')
    assert.equal((await write('complete', undefined, { revision: revision - 1 })).json().revision, revision)
    assert.deepEqual(run.stats, { firstCorrect: 0, firstWrong: 1, hints: 0, retryCorrect: 0,
      reappearanceCorrect: 0, revealed: 0, skipped: 0, assessed: 1, pending: 1 })
    const mistakes = (await call('GET', '/api/study/mistakes')).json().items
    assert.equal(mistakes.find(item => item.question.id === previous.id).errors, 1)
    assert.equal(mistakes.find(item => item.question.id === previous.id).question.placement, undefined)
    assert.equal(mistakes.find(item => item.question.id === trace.id).failures, 2)
    assert.equal((await call('GET', '/api/me')).json().checkins.length, 1)
    const db = createDb(dataDir)
    try {
      assert.deepEqual(db.sqlite.prepare(`SELECT source, round, immediate_retry FROM study_attempt_events WHERE scope=? ORDER BY id`).all(studyScope), [
        { source: 'warmup', round: 0, immediate_retry: 0 },
        { source: 'lesson', round: 0, immediate_retry: 0 },
        { source: 'lesson', round: 0, immediate_retry: 1 },
      ])
    } finally {
      db.sqlite.close()
    }
  } finally {
    await app.close()
  }
})

test('graded retry checkpoints, drafts and history survive device changes without duplicating mistakes', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-graded-study-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const app = await createApp({ dataDir })
  try {
    const registration = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'graded_learner', password: 'study-test-password', nickname: '重试' } })
    assert.equal(registration.statusCode, 201)
    const firstDevice = { cookie: registration.headers['set-cookie'].split(';')[0] }
    const login = await app.inject({ method: 'POST', url: '/api/auth/login',
      payload: { username: 'graded_learner', password: 'study-test-password' } })
    assert.equal(login.statusCode, 200, login.body)
    const secondDevice = { cookie: login.headers['set-cookie'].split(';')[0] }
    const scope = 'lesson:hiragana:h01'
    const endpoint = '/api/study/session'
    const base = { stageId: 'hiragana', lessonId: 'h01', version: 0 }
    const input = { ...base, id: 'input:home:1', kind: 'input', key: 'home', knowledgeIds: ['word/home'] }
    const trace = { ...base, id: 'trace:e:1', kind: 'trace', key: 'e', knowledgeIds: ['e'] }
    const run = newRun([input, { ...input, id: 'input:home:2' }, trace], 'lesson')
    let revision = 0
    const request = (method, url, payload, headers = firstDevice) => app.inject({ method, url, headers, payload })
    const draft = (typed, draftVersion, override = {}, headers) => request('PATCH', endpoint + '/draft',
      { scope, id: run.id, cursor: run.cursor, revision, typed, draftVersion, ...override }, headers)
    const snapshot = async () => {
      const response = await request('GET', endpoint + '?scope=' + scope, undefined, secondDevice)
      assert.equal(response.statusCode, 200, response.body)
      assert.equal(response.json().revision, revision)
      return response.json().session
    }
    const write = (mutationId, event, override = {}, headers) => request('PUT', endpoint,
      { scope, revision, mutationId, session: run, event, complete: run.finished, ...override }, headers)
    const save = async (mutationId, event, headers) => {
      const response = await write(mutationId, event, {}, headers)
      assert.equal(response.statusCode, 200, response.body)
      revision = response.json().revision
    }

    await save('start')
    const firstDraft = await draft('i', 1700000000001)
    assert.equal(firstDraft.statusCode, 204, firstDraft.body)
    assert.equal((await draft('out-of-order', 1700000000000)).statusCode, 204)
    assert.equal((await draft('old revision', 1700000000002, { revision: 0 }, secondDevice)).statusCode, 204)
    assert.equal((await draft('too long'.repeat(17), 1700000000002)).statusCode, 400)
    assert.equal((await snapshot()).typed, 'i')
    run.typed = 'ix'
    const soft = recordOutcome(run, 'retry_available', { answer: 'ix', expected: 'ie', reason: 'spelling' })
    await save('soft', soft)
    assert.equal((await write('soft', soft, { revision: revision - 1 }, secondDevice)).json().revision, revision)
    assert.equal((await write('repeat-soft', soft, {}, secondDevice)).json().error, 'invalid_study_retry')
    assert.equal((await write('reset-soft', undefined, { session: { ...run, inputRetried: undefined, inputRetryReason: undefined } }, secondDevice)).json().error, 'invalid_study_retry')
    assert.equal((await draft('ie', 1700000000003, {}, secondDevice)).statusCode, 204)
    const restored = await snapshot()
    assert.equal(restored.typed, 'ie')
    assert.equal(restored.inputRetryReason, 'spelling')
    assert.equal(restored.inputRetried, true)
    assert.equal((await request('GET', '/api/study/mistakes')).json().total, 0)

    Object.assign(run, restored)
    const corrected = recordOutcome(run, 'acceptable', { answer: 'ie', expected: 'ie' })
    assert.equal(corrected.immediateRetry, true)
    await save('corrected', corrected, secondDevice)
    assert.equal((await draft('after-answer', 1700000000004)).statusCode, 204)
    assert.equal((await snapshot()).typed, 'ie')
    assert.equal((await request('GET', '/api/study/mistakes')).json().total, 0)

    nextQuestion(run)
    await save('next-input')
    const anotherSoft = recordOutcome(run, 'retry_available', { answer: 'e', expected: 'ie', reason: 'missing_character' })
    await save('another-soft', anotherSoft)
    const wrongAnswer = recordOutcome(run, 'incorrect', { answer: 'lei', expected: 'ie', reason: 'spelling' })
    await save('wrong-answer', wrongAnswer)
    assert.equal((await write('wrong-answer', wrongAnswer, { revision: revision - 1 })).json().revision, revision)
    assert.equal((await snapshot()).reappearanceCandidates[0].wrongChoice, 'lei')
    const spelling = (await request('GET', '/api/study/mistakes')).json().items[0]
    assert.equal(spelling.errors, 1)
    assert.equal(spelling.lastAnswer, 'lei')
    assert.equal(spelling.lastErrorReason, 'spelling')

    nextQuestion(run)
    await save('next-trace')
    const traceRetry = recordOutcome(run, 'retry_available', { score: 59, reason: 'trace_coverage' })
    await save('trace-retry', traceRetry)
    assert.equal((await snapshot()).failedTrace, 1)
    assert.equal((await request('GET', '/api/study/mistakes?kind=trace')).json().total, 0)
    const traceFailure = recordOutcome(run, 'incorrect', { score: 63, reason: 'trace_similarity' })
    await save('trace-failure', traceFailure)
    const traceMistake = (await request('GET', '/api/study/mistakes?kind=trace')).json().items[0]
    assert.equal(traceMistake.failures, 1)
    assert.equal(traceMistake.lastErrorReason, 'trace_similarity')
    assert.deepEqual((await request('GET', '/api/progress')).json().knowledgeByStage.hiragana, ['e'])
    nextQuestion(run)
    await save('finish')
    const db = createDb(dataDir)
    try {
      assert.deepEqual(db.sqlite.prepare(`SELECT outcome,immediate_retry AS retried,error_reason AS reason
        FROM study_attempt_events WHERE attempt_id=? ORDER BY id`).all(run.id), [
        { outcome: 'retry_available', retried: 0, reason: 'spelling' },
        { outcome: 'acceptable', retried: 1, reason: null },
        { outcome: 'retry_available', retried: 0, reason: 'missing_character' },
        { outcome: 'incorrect', retried: 1, reason: 'spelling' },
        { outcome: 'retry_available', retried: 0, reason: 'trace_coverage' },
        { outcome: 'incorrect', retried: 1, reason: 'trace_similarity' },
      ])
    } finally {
      db.sqlite.close()
    }
  } finally {
    await app.close()
  }
})
