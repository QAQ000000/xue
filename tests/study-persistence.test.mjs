import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { createDb } = await tsImport('../server/src/db.ts', import.meta.url)
const { newRun, nextQuestion, recordOutcome } = await tsImport('../src/learn/study-run.ts', import.meta.url)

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
