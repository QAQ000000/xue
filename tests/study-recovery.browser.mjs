import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import Database from 'better-sqlite3'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { newRun } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-recovery-'))
const password = 'local-recovery-test'
const scope = 'lesson:hiragana:h01'
const item = { id: 'h01:listen:e:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
  kind: 'listen', knowledgeIds: ['e'], target: 'e', options: ['i', 'e', 'o'] }
let app, base, browser, db

before(async () => {
  app = await createApp({ dataDir })
  base = await app.listen({ host: '127.0.0.1', port: 0 })
  db = new Database(join(dataDir, 'hiyori.sqlite'), { readonly: true })
  browser = await chromium.launch({ channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome' })
})

after(async () => {
  await browser?.close()
  db?.close()
  await app?.close()
  await rm(dataDir, { recursive: true, force: true })
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function device(t, username, questions) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(async () => { await page.close(); assert.deepEqual(errors, []) })
  const credentials = { username, password, nickname: username }
  const auth = await page.request.post(base + '/api/auth/' + (questions ? 'register' : 'login'), { data: credentials })
  assert.equal(auth.status(), questions ? 201 : 200, await auth.text())
  if (questions) {
    const seed = await page.request.put(base + '/api/study/session', { data: {
      scope, revision: 0, mutationId: 'start', session: newRun(questions, 'lesson'),
    } })
    assert.equal(seed.status(), 200, await seed.text())
  }
  return page
}

async function resume(page) {
  await page.goto(base)
  await button(page, '继续学习').tap()
  await page.locator('.lesson-progress').waitFor()
}

async function checkpoint(page) {
  const saved = await page.request.get(base + '/api/study/session?scope=' + scope)
  return (await saved.json()).session
}

for (const interrupted of [false, true]) {
  test('a remote completion refreshes the map without replaying the answer' + (interrupted ? ' after a failed refresh' : ''), async t => {
    const username = interrupted ? 'retry_sync' : 'conflict_sync'
    const first = await device(t, username, [{ ...item, id: 'h01:read:e:1', kind: 'read' }])
    const other = await device(t, username)
    await Promise.all([resume(first), resume(other)])
    await button(first, 'e').tap()
    await button(first, '完成').tap()
    await first.locator('.study-result').waitFor()
    if (interrupted) await other.route('**/api/progress', route => route.abort(), { times: 1 })
    const conflict = other.waitForResponse(response => response.status() === 409)
    await button(other, 'i').tap()
    await conflict
    if (interrupted) await button(other, '重新同步进度').tap()
    await other.locator('.study-result').waitFor()
    assert.equal(await other.locator('.study-result.arriving').count(), 0)
    assert.equal(await other.locator('.metric.green strong').textContent(), '100%')
    assert.equal(await other.locator('#days').innerText(), '1 天')
    const saved = await checkpoint(other)
    assert.equal(db.prepare('SELECT count(*) FROM study_attempt_events WHERE attempt_id=?').pluck().get(saved.id), 1)
    await button(other, '继续下一关').tap()
    await other.locator('.lesson-progress[data-lesson-id=h02]').waitFor()
    await button(other, '退出').tap()
    await button(other, '再练一次').waitFor()
    await button(other, '继续学习').waitFor()
  })
}

test('a stale spelling answer recovers the retry and a lost response never counts it twice', async t => {
  const first = await device(t, 'spelling_sync', [{
    id: 'h01:input:home:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
    kind: 'input', key: 'home', knowledgeIds: ['word/home'],
  }])
  const other = await device(t, 'spelling_sync')
  await Promise.all([resume(first), resume(other)])
  await first.getByRole('textbox').fill('ixe')
  await button(first, '检查拼写').tap()
  await first.locator('.soft-retry').waitFor()
  await other.getByRole('textbox').fill('ie')
  await button(other, '检查拼写').tap()
  await other.locator('.soft-retry').waitFor()
  assert.equal(await other.getByRole('textbox').inputValue(), 'ixe')
  assert.equal(await other.locator('.study-feedback').count(), 0)

  const mutations = []
  await other.route('**/api/study/session', async route => {
    mutations.push(route.request().postDataJSON().mutationId)
    if (mutations.length === 1) {
      await route.fetch()
      return route.abort()
    }
    await route.continue()
  }, { times: 2 })
  await other.getByRole('textbox').fill('ie')
  await button(other, '检查拼写').tap()
  await button(other, '完成').tap()
  await other.locator('.study-result').waitFor()
  assert.equal(mutations.length, 2)
  assert.equal(mutations[0], mutations[1])
  const saved = await checkpoint(other)
  assert.equal(saved.stats.firstCorrect, 0)
  assert.equal(saved.stats.immediateRetryCorrect, 1)
  assert.deepEqual(db.prepare('SELECT outcome FROM study_attempt_events WHERE attempt_id=? ORDER BY id').pluck().all(saved.id),
    ['retry_available', 'correct'])
})

test('silent listening can switch to reading, resume it, and wait for a late Japanese voice', async t => {
  const page = await device(t, 'silent_read', [item, { ...item, id: 'h01:listen:e:2' }])
  await page.addInitScript(() => {
    window.SpeechSynthesisUtterance = class {}
    speechSynthesis.getVoices = () => []
    speechSynthesis.speak = utterance => { utterance.onstart(); utterance.onend() }
  })
  await resume(page)
  const alternate = button(page, '改练看字选读音')
  await alternate.waitFor()
  assert.ok(await button(page, 'え').isDisabled())
  assert.equal(await button(page, '跳过').count(), 0)
  assert.equal(await button(page, '查看答案').count(), 0)
  await alternate.tap()
  await page.getByRole('heading', { name: '看字选读音' }).waitFor()
  const switched = await checkpoint(page)
  assert.equal(switched.queue[0].kind, 'read')
  assert.notEqual(switched.queue[0].id, item.id)
  assert.equal(switched.stats.assessed, 0)
  assert.equal(db.prepare('SELECT count(*) FROM study_attempt_events WHERE attempt_id=?').pluck().get(switched.id), 0)
  await resume(page)
  await button(page, 'e').tap()
  await button(page, '继续').tap()
  await page.getByText('正在加载读音…').waitFor()
  await page.evaluate(() => {
    speechSynthesis.getVoices = () => [{ lang: 'ja-JP' }]
    speechSynthesis.dispatchEvent(new Event('voiceschanged'))
  })
  await button(page, 'え').tap()
  await button(page, '完成').tap()
  await page.locator('.study-result').waitFor()
  const final = await checkpoint(page)
  assert.equal(final.stats.firstCorrect, 2)
  assert.equal(final.stats.pending, 0)
  assert.deepEqual(db.prepare('SELECT kind FROM study_attempt_events WHERE attempt_id=? ORDER BY id').pluck().all(final.id), ['read', 'listen'])
  assert.deepEqual((await (await page.request.get(base + '/api/study/mistakes')).json()).items, [])
})

test('blocked autoplay allows manual playback, broken recordings fall back to speech, speech failure allows substitution', async t => {
  const page = await device(t, 'playback_modes', [1, 2, 3].map(n => ({ ...item, id: 'h01:listen:e:' + n })))
  await page.route('**/api/courses/hiragana', async route => {
    const response = await route.fetch()
    const course = await response.json()
    course.assets['sound/e'] = '/test.mp3'
    await route.fulfill({ response, json: course })
  })
  await page.addInitScript(() => {
    window.mode = 'blocked'
    window.Audio = class {
      pause() {}
      async play() {
        if (window.mode === 'blocked') throw new DOMException('', 'NotAllowedError')
        if (window.mode === 'broken') throw new DOMException('', 'NotSupportedError')
        this.onended()
      }
    }
    window.SpeechSynthesisUtterance = class {}
    speechSynthesis.getVoices = () => [{ lang: 'ja-JP' }]
    speechSynthesis.speak = utterance => {
      window.spoken = (window.spoken ?? 0) + 1
      if (window.failSpeech) utterance.onerror({ error: 'synthesis-failed' })
      else utterance.onend()
    }
  })
  await resume(page)
  await page.getByText(/已阻止自动播放/).waitFor()
  assert.ok(await button(page, 'え').isDisabled())
  await page.evaluate(() => { window.mode = 'recorded' })
  await button(page, '播放读音').tap()
  await button(page, 'え').tap()
  assert.equal(await page.evaluate(() => window.spoken ?? 0), 0)
  await page.evaluate(() => { window.mode = 'broken' })
  await button(page, '继续').tap()
  await page.waitForFunction(() => window.spoken > 0)
  await button(page, 'え').tap()
  await page.evaluate(() => { window.failSpeech = true })
  await button(page, '继续').tap()
  await page.getByText(/读音播放失败/).waitFor()
  await button(page, '改练看字选读音').tap()
  await button(page, 'i').tap()
  await button(page, '完成').tap()
  await page.locator('.study-result').waitFor()
  const mistakes = (await (await page.request.get(base + '/api/study/mistakes')).json()).items
  assert.deepEqual(mistakes.map(row => [row.question.kind, row.errors, row.skips]), [['read', 1, 0]])
})
