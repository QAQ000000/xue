import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { newRun, nextQuestion, recordOutcome } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const { studyQuestions } = await tsImport('../src/learn/study-questions.ts', import.meta.url)

test('admin records merge lesson attempts with completions and count each learner separately', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-admin-records-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  let clock = new Date('2026-12-01T12:00:00Z')
  const adminUsername = 'records_admin'
  const adminPassword = 'records-admin-test-phrase'
  const app = await createApp({ dataDir, studyDate: () => clock, adminUsername, adminPassword })
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: adminUsername, password: adminPassword } })
    assert.equal(login.statusCode, 200)
    const learner = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'records_student', password: 'records-student-test-phrase', nickname: '学员' } })
    assert.equal(learner.statusCode, 201)
    const id = learner.json().id
    async function adminUsers(suffix) {
      const result = await app.inject({ url: '/api/admin/users' + suffix, headers: { cookie: login.headers['set-cookie'].split(';')[0] } })
      assert.equal(result.statusCode, 200, result.body)
      return result.json()
    }
    async function save(scope, session, revision, answer = false) {
      const event = answer ? recordOutcome(session, 'correct') : undefined
      if (answer) nextQuestion(session)
      const result = await app.inject({ method: 'PUT', url: '/api/study/session',
        headers: { cookie: learner.headers['set-cookie'].split(';')[0] },
        payload: { scope, session, revision, mutationId: 'save-' + revision, event, restart: true, complete: session.finished } })
      assert.equal(result.statusCode, 200, result.body)
    }
    async function record(status, completed) {
      const details = await adminUsers('/' + id)
      assert.equal(details.user.completedLessons, Number(completed))
      assert.equal(details.lessons.length, 1)
      const [lesson] = details.lessons
      assert.equal(lesson.lessonTitle, '读出第一个词')
      assert.equal(lesson.status, status)
      assert.equal(lesson.completed, completed)
      return lesson
    }

    const scope = 'lesson:hiragana:h01'
    const questions = (...keys) => studyQuestions(keys.map(key => ({ kind: 'trace', key })), 'hiragana', 'h01', 0)
    await save('practice', newRun(questions('a'), 'weakness'), 0)
    assert.deepEqual((await adminUsers('/' + id)).lessons, [])
    const first = newRun(questions('a', 'i'), 'lesson')
    await save(scope, first, 0, true)
    assert.equal((await record('learning', false)).currentActivity, 1)
    await save(scope, first, 1, true)
    const original = await record('completed', true)
    assert.equal(original.independentCorrect, 2)

    clock = new Date('2026-12-02T12:00:00Z')
    const addition = newRun(questions('u'), 'lesson', { supplement: true })
    await save(scope, addition, 2)
    assert.equal((await record('supplement', true)).independentCorrect, 2)
    await save(scope, addition, 3, true)
    assert.deepEqual(await record('completed', true), original)
    await save(scope, newRun(questions('a'), 'lesson', { replay: true }), 4)
    assert.equal((await record('replay', true)).independentCorrect, 2)

    const { users, total } = await adminUsers('?q=records_')
    assert.equal(total, 2)
    const stats = users.map(user => [user.username, user.streak, user.completedLessons]).sort()
    assert.deepEqual(stats, [[adminUsername, 0, 0], ['records_student', 2, 1]])
    const second = await adminUsers('?q=records_&pageSize=1&page=2')
    assert.deepEqual(second.users, [users[1]])
    assert.deepEqual((await adminUsers('?q=records_&pageSize=1&page=3')).users, [])
  } finally {
    await app.close()
  }
})
