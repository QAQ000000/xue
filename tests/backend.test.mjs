import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const adminCredentials = { username: 'teacher', password: 'test-teacher-phrase-24' }
const learnerCredentials = { username: 'learner', password: 'test-learner-phrase-24', nickname: '小林' }

function session(response) {
  assert.match(response.headers['set-cookie'], /HttpOnly; SameSite=Lax; Max-Age=2592000/)
  return { cookie: response.headers['set-cookie'].split(';')[0] }
}

test('accounts, course administration and learning records survive a server restart', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-api-'))
  const options = { dataDir, adminUsername: adminCredentials.username, adminPassword: adminCredentials.password, studyTimeZone: 'Asia/Shanghai' }
  let app = await createApp(options)
  try {
    const request = (method, url, payload, headers) => app.inject({ method, url, payload, headers })
    const unauthorized = await request('GET', '/api/progress')
    assert.equal(unauthorized.statusCode, 401)
    const crossOrigin = await request('POST', '/api/auth/register', learnerCredentials, { origin: 'http://unrelated.example' })
    assert.equal(crossOrigin.statusCode, 403)

    const joined = await request('POST', '/api/auth/register', { ...learnerCredentials, role: 'admin' })
    assert.equal(joined.statusCode, 201)
    const user = joined.json()
    assert.equal(user.role, 'user')
    assert.equal(user.passwordHash, undefined)
    const learner = session(joined)
    const duplicate = await request('POST', '/api/auth/register', { ...learnerCredentials, username: 'LEARNER' })
    assert.equal(duplicate.statusCode, 409)
    const restricted = await request('GET', '/api/admin/users', undefined, learner)
    assert.equal(restricted.statusCode, 403)
    const wrongPassword = await request('POST', '/api/auth/login', { ...adminCredentials, password: 'wrong-password' })
    assert.equal(wrongPassword.statusCode, 401)
    const admin = session(await request('POST', '/api/auth/login', adminCredentials))

    const addedGrade = await request('POST', '/api/admin/grades', { id: 'year2', name: '二年级', position: 1 }, admin)
    assert.equal(addedGrade.statusCode, 201)
    const addedStage = await request('POST', '/api/admin/grades/year1/stages', { id: 'reading', name: '阅读', position: 2 }, admin)
    assert.equal(addedStage.statusCode, 201)
    const reordered = await request('PATCH', '/api/admin/stages/kanji', { name: '汉字', position: 1 }, admin)
    assert.equal(reordered.statusCode, 200)
    const catalog = (await request('GET', '/api/admin/courses', undefined, admin)).json()
    assert.deepEqual(catalog.grades.map(({ id, position }) => [id, position]), [['year2', 1], ['year1', 2]])
    assert.deepEqual(catalog.grades[1].stages.map(({ id }) => id), ['kanji', 'hiragana', 'reading', 'katakana'])

    const invalid = await request('PUT', '/api/progress/unknown', { completed: true }, learner)
    assert.equal(invalid.statusCode, 404)
    const event = { lessonId: 'h01', activityType: 'trace', correct: true, usedHint: true, knowledgeIds: ['a'], eventId: 'h01:trace:a', version: 0 }
    for (const eventId of [undefined, '', '   ']) {
      const missing = await request('POST', '/api/events', { ...event, eventId }, learner)
      assert.equal(missing.statusCode, 400)
      assert.deepEqual(missing.json(), { error: 'invalid_event' })
    }
    assert.deepEqual((await request('GET', '/api/me', undefined, learner)).json().checkins, [])
    const invalidKnowledge = await request('POST', '/api/events', { ...event, knowledgeIds: ['unavailable'] }, learner)
    assert.equal(invalidKnowledge.statusCode, 400)
    assert.equal((await request('POST', '/api/events', event, learner)).statusCode, 200)
    assert.equal((await request('POST', '/api/events', { ...event, knowledgeIds: ['i'] }, learner)).statusCode, 200)
    assert.equal((await request('POST', '/api/events', { ...event, eventId: 'h01:trace:a:2' }, learner)).statusCode, 200)
    const records = new Database(path.join(dataDir, 'hiyori.sqlite'), { readonly: true })
    try {
      assert.deepEqual(records.prepare('SELECT event_id FROM study_events WHERE user_id=? ORDER BY id').pluck().all(user.id),
        ['h01:trace:a', 'h01:trace:a:2'])
    } finally { records.close() }
    const completion = await request('PUT', '/api/progress/h01', {
      completed: true, independentCorrect: 5, assistedCorrect: 2, session: null, version: 0,
    }, learner)
    assert.equal(completion.statusCode, 200)
    const attempt = { id: 'retry-h01', steps: [{ kind: 'listen', target: 'a', options: ['a', 'i'] }], index: 0, hint: true }
    const retry = await request('PUT', '/api/progress/h01', {
      completed: false, independentCorrect: 1, assistedCorrect: 0, session: attempt, version: 0,
    }, learner)
    assert.equal(retry.statusCode, 200)
    assert.equal(retry.json().progress.completed, true)
    assert.equal(retry.json().progress.independentCorrect, 5)
    assert.equal(retry.json().progress.assistedCorrect, 2)

    await app.close()
    app = await createApp(options)
    const me = (await request('GET', '/api/me', undefined, learner)).json()
    assert.equal(me.streak, 1)
    assert.deepEqual(me.checkins, [me.today])
    const progress = (await request('GET', '/api/progress', undefined, learner)).json()
    assert.deepEqual(progress.knowledgeByStage, { hiragana: ['a'] })
    assert.deepEqual(progress.lessons[0].session, attempt)
    assert.equal(progress.lessons[0].completed, true)
    const filtered = (await request('GET', '/api/admin/users?q=小林&page=1&pageSize=1', undefined, admin)).json()
    assert.equal(filtered.total, 1)
    assert.equal(filtered.users[0].completedLessons, 1)
    const details = (await request('GET', '/api/admin/users/' + user.id, undefined, admin)).json()
    assert.equal(details.user.streak, 1)
    assert.equal(details.lessons[0].lessonId, 'h01')
    assert.equal(details.totalCheckins, 1)

    assert.equal((await request('PATCH', '/api/admin/users/' + user.id, { disabled: true }, admin)).statusCode, 200)
    assert.equal((await request('GET', '/api/me', undefined, learner)).statusCode, 401)
    assert.equal((await request('POST', '/api/auth/login', learnerCredentials)).statusCode, 401)
    assert.equal((await request('PATCH', '/api/admin/users/' + user.id, { disabled: false }, admin)).statusCode, 200)
    const newSession = session(await request('POST', '/api/auth/login', learnerCredentials))
    const logout = await request('POST', '/api/auth/logout', undefined, newSession)
    assert.match(logout.headers['set-cookie'], /Max-Age=0/)
    assert.equal((await request('GET', '/api/me', undefined, newSession)).statusCode, 401)
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
