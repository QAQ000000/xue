import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'
import { ZipFile } from 'yazl'
import Database from 'better-sqlite3'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { newRun, nextQuestion, recordOutcome } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const { studyQuestions } = await tsImport('../src/learn/study-questions.ts', import.meta.url)
const credentials = { username: 'maintainer', password: 'package-test-phrase-24' }
const pilotPath = new URL('../course/pilot.json', import.meta.url)
const bundledCourseDir = path.resolve('course/bundled')

test('bundled courses start with 34 lessons and local audio, and install only once', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-bundled-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  app = await createApp({ dataDir, bundledCourseDir })
  const catalog = (await app.inject('/api/courses')).json()
  const stages = catalog.grades[0].stages
  assert.deepEqual(stages.map(s => [s.id, s.version, s.lessonCount]), [['hiragana', 2, 17], ['katakana', 1, 17]])
  for (const stage of stages) {
    const course = (await app.inject('/api/courses/' + stage.id)).json()
    assert.equal(course.lessons.length, 17)
    const audio = Object.values(course.assets)
    assert.equal(audio.length, stage.id === 'hiragana' ? 119 : 111)
    for (const url of audio) {
      assert.ok(url.startsWith('/api/course-media/' + stage.id + '/' + stage.version + '/'))
      const response = await app.inject(url)
      assert.equal(response.statusCode, 200)
      assert.match(response.headers['content-type'], /^audio\/mpeg/)
      assert.ok(response.rawPayload.length > 0)
    }
  }
  const folders = await readdir(path.join(dataDir, 'courses'))
  assert.equal(folders.length, 2)
  await app.close()
  app = await createApp({ dataDir, bundledCourseDir: path.join(dataDir, 'missing') })
  assert.deepEqual((await app.inject('/api/courses')).json(), catalog)
  assert.deepEqual(await readdir(path.join(dataDir, 'courses')), folders)
})

test('a failed bundled install leaves both stages empty and can be retried', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-retry-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const invalid = path.join(dataDir, 'invalid')
  await cp(bundledCourseDir, invalid, { recursive: true })
  await writeFile(path.join(invalid, 'year1-katakana-v1.zip'), 'corrupt')
  await assert.rejects(createApp({ dataDir, bundledCourseDir: invalid }), /内置课程包校验失败/)
  const db = new Database(path.join(dataDir, 'hiyori.sqlite'))
  try {
    db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON course_packages
      WHEN NEW.stage_id = 'katakana' BEGIN SELECT RAISE(ABORT, 'second stage failed'); END`)
    await assert.rejects(createApp({ dataDir, bundledCourseDir }), /second stage failed/)
    assert.equal(db.prepare('SELECT COUNT(*) FROM course_packages').pluck().get(), 0)
    assert.equal(db.prepare('SELECT MAX(version) FROM course_stages').pluck().get(), 0)
    assert.deepEqual(await readdir(path.join(dataDir, 'courses')), [])
    db.exec('DROP TRIGGER reject_second')
  } finally { db.close() }
  const app = await createApp({ dataDir, bundledCourseDir })
  try {
    assert.equal((await app.inject('/api/courses')).json().grades[0].stages.length, 2)
  } finally { await app.close() }
})

test('a learner on the pilot keeps the old course and session when bundles become available', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-pilot-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  app = await createApp({ dataDir })
  const learner = await app.inject({ method: 'POST', url: '/api/auth/register',
    payload: { username: 'pilot', password: 'pilot-student-01', nickname: '学员' } })
  assert.equal(learner.statusCode, 201)
  const headers = { cookie: learner.headers['set-cookie'].split(';')[0] }
  const before = (await app.inject('/api/courses')).json()
  const session = newRun(studyQuestions([{ kind: 'trace', key: 'a' }], 'hiragana', 'h01', 0), 'lesson')
  const scope = 'lesson:hiragana:h01'
  const saved = await app.inject({ method: 'PUT', url: '/api/study/session', headers,
    payload: { scope, revision: 0, mutationId: 'start', session } })
  assert.equal(saved.statusCode, 200)
  await app.close()
  app = await createApp({ dataDir, bundledCourseDir })
  assert.deepEqual((await app.inject('/api/courses')).json(), before)
  assert.deepEqual((await app.inject({ url: '/api/study/session?scope=' + scope, headers })).json(), saved.json())
})

async function packageFixture(version, arrange = () => {}) {
  const pilot = JSON.parse(await readFile(pilotPath, 'utf8'))
  const manifest = {
    schemaVersion: 1, version, courseId: pilot.courseId, gradeId: 'year1', stageId: 'hiragana',
    title: '平假名入门', minutesPerLesson: 10, knowledge: 'knowledge/kana.json',
    lessons: [], assets: { 'trace/a': 'strokes/a.json' },
  }
  const files = { 'strokes/a.json': { paths: ['M1 1L30 30'] } }
  arrange({ pilot, manifest, files })
  for (const lesson of pilot.lessons) {
    const key = 'lessons/' + lesson.id + '.json'
    manifest.lessons.push(key)
    files[key] = lesson
  }
  files['manifest.json'] = manifest
  files[manifest.knowledge] = { kana: pilot.kana, words: pilot.words }
  const zip = new ZipFile()
  for (const [file, value] of Object.entries(files)) zip.addBuffer(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)), file)
  zip.end()
  const chunks = []
  for await (const chunk of zip.outputStream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function courseImporter(app) {
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: credentials })
  assert.equal(login.statusCode, 200)
  const cookie = login.headers['set-cookie'].split(';')[0]
  const sendPackage = payload => app.inject({
    method: 'POST', url: '/api/admin/stages/hiragana/import',
    headers: { cookie, 'content-type': 'application/zip' }, payload,
  })
  return { cookie, sendPackage }
}

test('course updates keep learned words and spelling mistakes tied to the original word', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-words-'))
  const app = await createApp({ dataDir, adminUsername: credentials.username, adminPassword: credentials.password })
  try {
    const { sendPackage } = await courseImporter(app)
    const learner = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'reader', password: 'course-reader-test', nickname: '读者' } })
    assert.equal(learner.statusCode, 201)
    const headers = { cookie: learner.headers['set-cookie'].split(';')[0] }
    const read = async url => {
      const response = await app.inject({ url, headers })
      assert.equal(response.statusCode, 200, response.body)
      return response.json()
    }
    const scope = 'lesson:hiragana:h01'
    const run = newRun(studyQuestions([{ kind: 'word', key: 'home' }, { kind: 'input', key: 'home' }], 'hiragana', 'h01', 0), 'lesson')
    const save = async (revision, event) => {
      nextQuestion(run)
      const response = await app.inject({ method: 'PUT', url: '/api/study/session', headers,
        payload: { scope, revision, mutationId: event.instanceId, event, session: run, complete: run.finished } })
      assert.equal(response.statusCode, 200, response.body)
    }
    await save(0, recordOutcome(run, 'introduced'))
    await save(1, recordOutcome(run, 'incorrect', { answer: 'xxx', expected: 'ie', reason: 'spelling' }))
    const progress = await read('/api/progress')
    const mistakes = await read('/api/study/mistakes')
    assert.deepEqual(progress.knowledgeIds, ['word/home'])
    assert.equal(mistakes.items[0].expected, 'ie')

    const above = { display: 'うえ', reading: 'うえ', input: 'うえ', zh: '上面' }
    const invalid = await sendPackage(await packageFixture(1, ({ pilot }) => { pilot.words.home = above }))
    assert.equal(invalid.statusCode, 400)
    assert.equal(invalid.json().error, 'invalid_package')
    assert.match(invalid.json().message, /词条.*home/)
    assert.equal((await read('/api/courses/hiragana')).version, 0)

    const revise = ({ pilot }) => {
      pilot.words.home.zh = '家，住宅'
      pilot.words.above = above
      const activities = pilot.lessons[0].activities
      const original = activities.find(activity => activity.type === 'word')
      original.seconds = 45
      original.prompt = '读一读「いえ」，选出第二拍。'
      activities.splice(2, 0, { ...original, word: 'above', prompt: '「うえ」的第二拍是哪一个？' })
    }
    assert.deepEqual((await sendPackage(await packageFixture(1, revise))).json(), { status: 'imported', version: 1 })
    const current = await read('/api/courses/hiragana')
    assert.equal(current.words.home.zh, '家，住宅')
    assert.deepEqual(current.words.above, above)
    for (const field of ['display', 'reading', 'input']) {
      const rejected = await sendPackage(await packageFixture(2, fixture => {
        revise(fixture)
        fixture.pilot.words.home[field] = above[field]
      }))
      assert.equal(rejected.statusCode, 400, field)
      assert.match(rejected.json().message, /词条.*home/)
    }
    assert.deepEqual(await read('/api/courses/hiragana'), current)
    assert.deepEqual(await read('/api/progress'), progress)
    assert.deepEqual(await read('/api/study/mistakes'), mistakes)
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('course import rejects unplayable activities and invalid audio without replacing the current package', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-preflight-'))
  const app = await createApp({ dataDir, adminUsername: credentials.username, adminPassword: credentials.password })
  try {
    const { sendPackage } = await courseImporter(app)
    const spelling = (pilot, input) => {
      pilot.words.long = { display: 'き', reading: 'き', input, zh: '树' }
      pilot.lessons[1].activities.find(activity => activity.optionalInput).optionalInput = 'long'
    }
    const audio = ({ manifest, files }, file, bytes) => {
      manifest.assets['sound/a'] = file
      files[file] = bytes
    }
    const wave = await readFile(new URL('../src/learn/sounds/click.wav', import.meta.url))
    const valid = await packageFixture(1, fixture => {
      spelling(fixture.pilot, 'き'.repeat(64))
      audio(fixture, 'audio/sample.wav', wave)
    })
    assert.deepEqual((await sendPackage(valid)).json(), { status: 'imported', version: 1 })

    const reject = async (arrange, reason) => {
      const response = await sendPackage(await packageFixture(2, fixture => {
        spelling(fixture.pilot, 'き'.repeat(64))
        arrange(fixture)
      }))
      assert.equal(response.statusCode, 400, response.body)
      assert.equal(response.json().error, 'invalid_package')
      assert.match(response.json().message, reason)
    }
    await reject(({ pilot }) => {
      pilot.lessons.push({ id: 'h03', title: '空关', requires: ['h02'], activities: [{ type: 'summary', seconds: 600 }] })
    }, /h03.*结算/)
    for (const question of [['listen', 'xtsu', 'xtsu', 'e'], ['read', 'e', 'xtsu', 'e']]) {
      await reject(({ pilot }) => {
        pilot.kana.xtsu = ['っ', 'xtsu']
        pilot.lessons[0].activities[0].items.push('xtsu')
        pilot.lessons[0].activities[1].questions[0] = question
      }, /h01.*っ/)
    }
    await reject(({ pilot }) => { pilot.kana.i[1] = 'e' }, /h01.*读音/)
    await reject(({ pilot }) => {
      pilot.lessons[0].activities[1].questions = [['read', 'e', 'a', 'e']]
      pilot.lessons[0].activities[3].questions = [['read', 'i', 'u', 'i']]
      pilot.kana.i[1] = 'e'
    }, /h01.*配对.*读音/)
    for (const input of ['い'.repeat(129), 'き'.repeat(65)]) {
      await reject(({ pilot }) => { pilot.words.long.input = input }, /h02.*long.*128/)
    }
    await reject(fixture => audio(fixture, 'audio/sample.mp3', Buffer.from('not-audio!!')), /sample\.mp3/)
    await reject(fixture => audio(fixture, 'audio/sample.ogg', wave), /sample\.ogg/)
    const current = (await app.inject('/api/courses/hiragana')).json()
    assert.equal(current.version, 1)
    assert.deepEqual((await app.inject(current.assets['sound/a'])).rawPayload, wave)
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('ZIP imports activate an intact edition and backups restore data and old assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'hiyori-course-'))
  const dataDir = path.join(root, 'live')
  const backup = path.join(root, 'backup')
  const restored = path.join(root, 'restored')
  let app = await createApp({ dataDir, adminUsername: credentials.username, adminPassword: credentials.password })
  try {
    const { cookie, sendPackage } = await courseImporter(app)
    const read = async (url) => {
      const response = await app.inject(url)
      assert.equal(response.statusCode, 200)
      return response.json()
    }
    const first = await packageFixture(1)
    assert.deepEqual((await sendPackage(first)).json(), { status: 'imported', version: 1 })
    assert.deepEqual((await sendPackage(first)).json(), { status: 'unchanged', version: 1 })
    assert.equal((await sendPackage(await packageFixture(2, ({ manifest }) => { manifest.gradeId = 'year2' }))).statusCode, 400)
    assert.equal((await sendPackage(await packageFixture(2, ({ files }) => { delete files['strokes/a.json'] }))).statusCode, 400)
    assert.equal((await sendPackage(await packageFixture(2, ({ files }) => { files['strokes/a.json'] = { paths: [] } }))).statusCode, 400)
    assert.equal((await sendPackage(await packageFixture(2, ({ files }) => { files['unlisted.txt'] = 'extra' }))).statusCode, 400)
    assert.equal((await sendPackage(await packageFixture(2, ({ pilot }) => { pilot.lessons[0].activities[1].questions[0][2] = 'ka' }))).statusCode, 400)
    assert.equal((await sendPackage(await packageFixture(2, ({ pilot }) => {
      pilot.lessons.pop()
      delete pilot.words.station
      for (const key of ['ka', 'ki', 'ku', 'ke', 'ko']) delete pilot.kana[key]
    }))).statusCode, 400)
    assert.equal((await read('/api/courses/hiragana')).version, 1)
    const second = await packageFixture(2, ({ pilot, files }) => {
      pilot.lessons[0].title = '读出第一个词 · 更新'
      pilot.lessons.reverse()
      files['strokes/a.json'] = { paths: ['M2 2L40 40'] }
    })
    assert.deepEqual((await sendPackage(second)).json(), { status: 'imported', version: 2 })
    assert.equal((await sendPackage(first)).statusCode, 400)
    const current = await read('/api/courses/hiragana')
    const prior = await read('/api/courses/hiragana?version=1')
    assert.deepEqual(current.lessons.map(lesson => lesson.id), prior.lessons.map(lesson => lesson.id).reverse())
    assert.match(current.lessons.find(lesson => lesson.id === 'h01').title, /更新/)
    assert.deepEqual(await read(prior.assets['trace/a']), { paths: ['M1 1L30 30'] })

    await app.close()
    await mkdir(backup)
    await cp(dataDir, backup, { recursive: true })
    await cp(backup, restored, { recursive: true })
    app = await createApp({ dataDir: restored, bundledCourseDir })
    assert.equal((await app.inject('/api/courses/katakana')).statusCode, 404)
    const restoredAdmin = await app.inject({ url: '/api/me', headers: { cookie } })
    assert.equal(restoredAdmin.json().role, 'admin')
    assert.deepEqual(await read(prior.assets['trace/a']), { paths: ['M1 1L30 30'] })
    assert.deepEqual(await read(current.assets['trace/a']), { paths: ['M2 2L40 40'] })
    assert.equal((await read('/api/courses/hiragana')).version, 2)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})
