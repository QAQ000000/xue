import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'
import { ZipFile } from 'yazl'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const credentials = { username: 'maintainer', password: 'package-test-phrase-24' }
const pilotPath = new URL('../course/pilot.json', import.meta.url)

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
  for (const [file, value] of Object.entries(files)) zip.addBuffer(Buffer.from(JSON.stringify(value)), file)
  zip.end()
  const chunks = []
  for await (const chunk of zip.outputStream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

test('ZIP imports activate an intact edition and backups restore data and old assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'hiyori-course-'))
  const dataDir = path.join(root, 'live')
  const backup = path.join(root, 'backup')
  const restored = path.join(root, 'restored')
  let app = await createApp({ dataDir, adminUsername: credentials.username, adminPassword: credentials.password })
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: credentials })
    assert.equal(login.statusCode, 200)
    const cookie = login.headers['set-cookie'].split(';')[0]
    const sendPackage = payload => app.inject({
      method: 'POST', url: '/api/admin/stages/hiragana/import',
      headers: { cookie, 'content-type': 'application/zip' }, payload,
    })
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
    app = await createApp({ dataDir: restored })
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
