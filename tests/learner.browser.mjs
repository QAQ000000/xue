import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices, webkit } from 'playwright'
import { tsImport } from 'tsx/esm/api'
import { ZipFile } from 'yazl'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { newRun } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-browser-'))
const admin = { username: 'browser-admin', password: 'isolated-browser-admin' }
const username = `browser_${Date.now()}`
const nickname = 'MobileLayoutRegressionTest123456'
const password = 'isolated-browser-test'
const importedTrace = 'M18 32C48 28 62 20 87 14'
const errors = []
let app
let browser

function inspectErrors(page) {
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', entry => { if (entry.type() === 'error' && !entry.text().includes('401 (Unauthorized)')) errors.push(entry.text()) })
}

function mockJapaneseVoice() {
  window.utterances = []
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  window.speechSynthesis.getVoices = () => [{ lang: 'ja-JP' }]
  window.speechSynthesis.speak = utterance => {
    window.utterances.push(utterance.text)
    utterance.onstart?.()
    utterance.onend?.()
  }
}

async function drawGuide(page) {
  const strokes = await page.locator('.board g[stroke="#c3d8d3"] path').evaluateAll(paths => paths.map(path => {
    const length = path.getTotalLength()
    const segments = Math.max(2, Math.ceil(length / 4))
    const matrix = path.getScreenCTM()
    return Array.from({ length: segments + 1 }, (_, index) => {
      const point = path.getPointAtLength(length * index / segments).matrixTransform(matrix)
      return { x: point.x, y: point.y }
    })
  }))
  assert.ok(strokes.length)
  for (const points of strokes) {
    await page.mouse.move(points[0].x, points[0].y)
    await page.mouse.down()
    for (const point of points.slice(1)) await page.mouse.move(point.x, point.y)
    await page.mouse.up()
  }
}

async function drawOffGuide(page, board) {
  await board.scrollIntoViewIfNeeded()
  const box = await board.boundingBox()
  assert.ok(box)
  const x = box.x + box.width * 0.1
  await page.mouse.move(x, box.y + box.height * 0.12)
  await page.mouse.down()
  await page.mouse.move(x, box.y + box.height * 0.88, { steps: 12 })
  await page.mouse.up()
}

async function checkTraceFailure(page) {
  const board = page.locator('.board svg')
  const check = page.getByRole('button', { name: '检查书写', exact: true })
  await board.scrollIntoViewIfNeeded()
  const box = await board.boundingBox()
  assert.ok(box)
  assert.equal(await check.isEnabled(), false)
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.click(point.x, point.y)
  assert.equal(await check.isEnabled(), false)
  await drawOffGuide(page, board)
  await check.click()
  await page.locator('.soft-retry').getByText(/请再描一次/).waitFor()
  assert.equal(await check.isEnabled(), false)
  const before = await savedRun(page, false, 'h01')
  const beforeLibrary = await (await page.request.get(new URL('/api/study/mistakes', page.url()).href)).json()
  assert.ok(!beforeLibrary.items.some(item => item.question.id === before.queue[before.cursor].id))
  await page.reload()
  await page.getByRole('button', { name: '继续学习' }).click()
  await page.locator('.soft-retry').getByText(/请再描一次/).waitFor()
  await drawOffGuide(page, board)
  await check.click()
  await page.locator('.study-feedback').getByText(/未通过/).waitFor()
  const saved = await savedRun(page, false, 'h01')
  assert.equal(saved.feedback.outcome, 'incorrect')
  assert.equal(saved.feedback.immediateRetry, true)
  const library = await (await page.request.get(new URL('/api/study/mistakes', page.url()).href)).json()
  const mistake = library.items.find(item => item.question.id === saved.feedback.question.id)
  assert.equal(mistake.errors + mistake.failures, 1)
  await page.getByRole('button', { name: '继续', exact: true }).click()
}

async function checkMobileRoad(page) {
  await page.waitForFunction(() => {
    const path = document.querySelector('.road path')
    const nodes = document.querySelectorAll('.path .node')
    if (!path?.getAttribute('d') || nodes.length < 2) return false
    const matrix = path.getScreenCTM()
    return [nodes[0], nodes[nodes.length - 1]].every((node, index) => {
      const point = path.getPointAtLength(index ? path.getTotalLength() : 0).matrixTransform(matrix)
      const box = node.getBoundingClientRect()
      return Math.hypot(point.x - box.left - box.width / 2, point.y - box.top - box.height / 2) < 1
    })
  })
}

async function checkMobileProgress(page) {
  const progress = page.locator('.lesson-progress')
  const layout = await progress.evaluate(node => {
    const centers = [...node.children].map(child => {
      const rect = child.getBoundingClientRect()
      return rect.top + rect.height / 2
    })
    return { rowOffset: Math.max(...centers) - Math.min(...centers), barWidth: node.querySelector('progress').clientWidth }
  })
  assert.ok(layout.rowOffset < 1, 'exit, progress and count share one row')
  assert.ok(layout.barWidth > 60, 'progress bar remains visible')
}

async function checkMapStates(browser, base) {
  const phone = await browser.newPage({ viewport: { width: 414, height: 896 }, isMobile: true, hasTouch: true })
  const firstNode = phone.locator('.stop .node').first()
  const sizes = [414, 390, 320]
  const layout = async () => {
    const measurements = []
    for (const width of sizes) {
      await phone.setViewportSize({ width, height: 896 })
      measurements.push(await phone.locator('.stop').evaluateAll(([first, second]) => ({
        firstHeight: first.getBoundingClientRect().height,
        secondTop: second.getBoundingClientRect().top,
        overflow: document.documentElement.scrollWidth > innerWidth,
      })))
    }
    return measurements
  }
  const post = async (path, data, status = 200, method = 'post') => {
    const result = await phone.request[method](base + path, { data })
    assert.equal(result.status(), status, await result.text())
  }
  try {
    await phone.goto(base)
    await phone.getByRole('button', { name: /第 1 关.*可开始/ }).waitFor()
    assert.ok(await phone.getByRole('button', { name: /第 2 关.*未解锁/ }).isDisabled())
    const guest = await layout()
    await post('/api/auth/register', { username: 'map_states', password, nickname: '地图回归' }, 201)
    await phone.reload()
    await phone.getByRole('button', { name: /可开始/ }).waitFor()
    await phone.locator('#days').getByText('0 天').waitFor()
    const fresh = await layout()

    const question = { id: 'h01:listen:e:1', stageId: 'hiragana', lessonId: 'h01', version: 0, kind: 'listen', knowledgeIds: ['e'], target: 'e', options: ['i', 'e', 'o'] }
    const stats = { firstCorrect: 1, firstWrong: 0, hints: 0, retryCorrect: 0, revealed: 0, skipped: 0, assessed: 1, pending: 0 }
    const snapshot = { id: 'map-main', source: 'lesson', queue: [question], stats, finished: false }
    await post('/api/study/session', { scope: 'lesson:hiragana:h01', revision: 0, mutationId: 'start', session: snapshot }, 200, 'put')
    await phone.reload()
    await phone.getByRole('button', { name: /第 1 关.*学习中/ }).waitFor()
    assert.match(await firstNode.getAttribute('class'), /\bcurrent\b/)
    const inProgress = await layout()

    await post('/api/events', {
      lessonId: 'h01', version: 0, activityType: 'word', correct: true,
      knowledgeIds: ['a', 'i', 'u', 'e', 'o', 'word/home'], eventId: 'map-learned',
    })
    await post('/api/study/session', {
      scope: 'lesson:hiragana:h01', revision: 1, mutationId: 'complete', complete: true,
      session: { ...snapshot, finished: true },
    }, 200, 'put')
    await phone.reload()
    await phone.getByRole('button', { name: /第 1 关.*已完成/ }).waitFor()
    assert.equal(await firstNode.innerText(), '✓')
    assert.match(await firstNode.getAttribute('class'), /\bdone\b/)
    assert.equal(await firstNode.evaluate(node => getComputedStyle(node, '::after').content), 'none')
    const completed = await layout()

    await post('/api/study/session', {
      scope: 'practice', revision: 0, mutationId: 'review', complete: true,
      session: { ...snapshot, id: 'map-review', source: 'mistakes', finished: true, stats: { ...stats, firstCorrect: 0, firstWrong: 1 } },
      event: { question, outcome: 'incorrect', round: 0, instanceId: '0-0', answer: 'i', expected: 'え' },
    }, 200, 'put')
    await phone.reload()
    await phone.getByRole('button', { name: /第 1 关.*待巩固/ }).waitFor()
    assert.equal(await firstNode.innerText(), '✓')
    assert.match(await firstNode.getAttribute('class'), /\bdone\b/)
    assert.equal(await firstNode.evaluate(node => getComputedStyle(node, '::after').backgroundColor), 'rgb(220, 104, 27)')
    assert.equal(await phone.locator('.stop').first().getByText('已完成 · 待巩固', { exact: true }).count(), 0)
    const needsReview = await layout()
    await checkMobileRoad(phone)

    assert.equal(guest[0].firstHeight, 114)
    assert.ok(guest.every(item => !item.overflow))
    for (const item of [fresh, inProgress, completed, needsReview]) assert.deepEqual(item, guest)
    console.log('Map layout stays aligned for guests and all progress states at 414px, 390px and 320px')
  } finally {
    await phone.close()
  }
}

async function checkResultLayout(page) {
  const layout = await page.locator('.result-actions').evaluate(actions => {
    const nav = document.querySelector('header nav')
    const limit = getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : innerHeight
    return {
      fits: document.documentElement.scrollWidth <= innerWidth,
      clipped: [...document.querySelectorAll('.metric dt')].filter(dt => dt.scrollWidth > dt.clientWidth).map(dt => dt.textContent),
      cards: [...document.querySelectorAll('.metric dd')].map(card => card.getBoundingClientRect().top),
      detailsVisible: (document.querySelector('.details-button')?.getBoundingClientRect().bottom ?? 0) <= actions.getBoundingClientRect().top,
      bottomGap: limit - actions.getBoundingClientRect().bottom,
      blocked: [...actions.querySelectorAll('button')].filter(button => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }).map(button => button.textContent),
    }
  })
  assert.ok(layout.fits)
  assert.deepEqual(layout.clipped, [])
  assert.ok(layout.detailsVisible)
  assert.equal(new Set(layout.cards).size, 1)
  assert.ok(Math.abs(layout.bottomGap) <= 1, 'result actions sit immediately above the bottom navigation or viewport edge')
  assert.deepEqual(layout.blocked, [])
}

async function checkStudySounds(browser, base, phone) {
  const page = await browser.newPage(phone ?? { viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(4000)
  inspectErrors(page)
  const activate = name => phone ? page.getByRole('button', { name, exact: true }).tap() : page.getByRole('button', { name, exact: true }).click()
  const events = () => page.evaluate(() => window.studySoundEvents)
  try {
    await page.addInitScript(() => {
      window.studySoundEvents = []
      window.studySoundsDecoded = 0
      window.studyDuckLevels = []
      window.completionStopped = false
      const target = AudioParam.prototype.setTargetAtTime
      AudioParam.prototype.setTargetAtTime = function (value, ...args) {
        window.studyDuckLevels.push(value)
        return target.call(this, value, ...args)
      }
      const decode = OfflineAudioContext.prototype.decodeAudioData
      OfflineAudioContext.prototype.decodeAudioData = async function (data) {
        const buffer = await decode.call(this, data)
        window.studySoundsDecoded++
        return buffer
      }
      const start = AudioBufferSourceNode.prototype.start
      const stop = AudioBufferSourceNode.prototype.stop
      const cueNames = new WeakMap()
      AudioBufferSourceNode.prototype.stop = function (...args) {
        if (cueNames.get(this) === 'complete') window.completionStopped = true
        return stop.apply(this, args)
      }
      AudioBufferSourceNode.prototype.start = function (...args) {
        start.apply(this, args)
        const name = { 120: 'click', 480: 'correct', 410: 'incorrect', 2370: 'complete' }[Math.round(this.buffer.duration * 1000)]
        if (args[2] !== undefined) throw new Error('Study WAV playback was truncated')
        cueNames.set(this, name)
        window.studySoundEvents.push({ name, at: performance.now() })
      }
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
      window.speechSynthesis.getVoices = () => [{ lang: 'ja-JP' }]
      window.speechSynthesis.cancel = () => { window.studyPromptPlaying = false }
      window.speechSynthesis.speak = utterance => {
        utterance.onstart?.()
        window.studySoundEvents.push({ name: utterance.text, at: performance.now() })
        if (utterance.text === 'う') window.studyPromptPlaying = true
        else setTimeout(() => utterance.onend?.(), 20)
      }
    })
    const registration = await page.request.post(base + '/api/auth/register', { data: { username: phone ? 'sounds_mobile' : 'sounds_desktop', password, nickname: '音效回归' } })
    assert.equal(registration.status(), 201, await registration.text())
    const questions = ['e', 'a', 'o', 'i'].map(target => ({
      id: `h01:read:${target}:1`, stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'read', knowledgeIds: [target], target, options: [target, ...['a', 'o', 'u'].filter(item => item !== target)].slice(0, 3),
    }))
    questions.push({
      id: 'h01:listen:u:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'listen', knowledgeIds: ['u'], target: 'u', options: ['u', 'o', 'a'],
    }, {
      id: 'h01:read:u:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'read', knowledgeIds: ['u'], target: 'u', options: ['u', 'o', 'a'],
    })
    const trained = await page.request.post(base + '/api/events', { data: {
      lessonId: 'h01', version: 0, activityType: 'word', correct: true,
      knowledgeIds: ['a', 'i', 'u', 'e', 'o'], eventId: 'sounds-learned',
    } })
    assert.equal(trained.status(), 200, await trained.text())
    const saved = await page.request.put(base + '/api/study/session', { data: {
      scope: 'lesson:hiragana:h01', revision: 0, mutationId: 'sounds-start', session: newRun(questions, 'lesson'),
    } })
    assert.equal(saved.status(), 200, await saved.text())
    await page.goto(base)
    await page.waitForFunction(() => window.studySoundsDecoded === 4)
    await activate('50音')
    await activate('首页')
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'click'))
    await activate('继续学习')
    await page.getByRole('heading', { name: '看字选读音' }).waitFor()
    assert.ok((await events()).every(event => event.name === 'click'))

    await activate('e')
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'え'))
    let timeline = await events()
    assert.deepEqual(timeline.slice(-2).map(event => event.name), ['correct', 'え'])
    assert.ok(timeline.at(-1).at - timeline.at(-2).at >= 240)
    assert.ok(await page.evaluate(() => window.studyDuckLevels.some(level => Math.abs(level - .6 * .22) < .0001)))
    await activate('继续')
    const beforeReveal = (await events()).length
    await activate('查看答案')
    await page.getByText('已查看答案', { exact: true }).waitFor()
    assert.deepEqual((await events()).slice(beforeReveal).map(event => event.name), ['incorrect'])
    await activate('继续')
    const beforeSkip = (await events()).length
    await activate('跳过')
    await page.locator('.lesson .big').getByText('い', { exact: true }).waitFor()
    assert.deepEqual((await events()).slice(beforeSkip).map(event => event.name), ['incorrect'])
    await activate('o')
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'い'))
    timeline = await events()
    assert.deepEqual(timeline.slice(-2).map(event => event.name), ['incorrect', 'い'])
    assert.ok(timeline.at(-1).at - timeline.at(-2).at >= 390)

    await activate('继续')
    await page.waitForFunction(() => window.studyPromptPlaying)
    await activate('お')
    await page.getByText('答错了', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.studyPromptPlaying), true)
    assert.deepEqual((await events()).filter(event => event.name !== 'click').map(event => event.name),
      ['correct', 'え', 'incorrect', 'incorrect', 'incorrect', 'い', 'う', 'incorrect'])
    await activate('继续')
    assert.equal(await page.getByRole('button', { name: '开始巩固' }).count(), 0)
    await page.getByText('6 / 6', { exact: true }).waitFor()
    const beforeFinalSkip = (await events()).length
    await activate('跳过')
    await page.getByRole('heading', { name: '本关完成！' }).waitFor()
    assert.equal(await page.locator('.study-result').evaluate(node => node.classList.contains('arriving')), Boolean(phone))
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'complete'))
    timeline = await events()
    const finalCues = timeline.slice(beforeFinalSkip)
    assert.deepEqual(finalCues.map(event => event.name), ['incorrect', 'complete'])
    assert.ok(finalCues[1].at - finalCues[0].at >= 380)
    assert.equal(timeline.filter(event => event.name === 'incorrect').length, 5)
    assert.equal(timeline.filter(event => event.name === 'complete').length, 1)
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '日和首页' }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '继续下一关' }).isVisible(), true)
    await activate('查看详情')
    const sheet = page.getByRole('dialog', { name: '学习详情' })
    assert.equal(await sheet.getByText(/待(?:巩固|复习)/).count(), 1)
    assert.equal(await sheet.getByText('使用提示').count(), 0)
    assert.equal(await sheet.getByText('巩固轮次').count(), 0)
    assert.equal(await sheet.getByRole('button', { name: '巩固剩余题目' }).count(), 0)
    assert.equal(await sheet.getByText('い', { exact: true }).count(), 1)
    assert.equal(await sheet.getByText('あ', { exact: true }).count(), 1)
    assert.equal(await sheet.getByText('う', { exact: true }).count(), 1)
    await activate('关闭详情')
    assert.equal(await page.locator('.study-result').evaluate(node => node.classList.contains('arriving')), false)
    const metrics = await page.locator('.metric strong').allTextContents()
    assert.deepEqual(metrics.slice(0, 2), ['6', '17%'])
    assert.match(metrics[2], /^\d+:\d{2}$/)
    for (const [width, height] of phone ? [[880, 540], [768, 720], [390, 720], [320, 568], [320, 720]] : [[881, 900], [1366, 900]]) {
      await page.setViewportSize({ width, height })
      await checkResultLayout(page)
      if (phone && width === 390 && process.env.HIYORI_RESULT_SCREENSHOT) await page.screenshot({ path: process.env.HIYORI_RESULT_SCREENSHOT })
    }
    if (phone) {
      await activate('继续下一关')
      await page.locator('.lesson-progress[data-lesson-id="h02"][data-placement="warmup"]').waitFor()
      await checkMobileProgress(page)
      assert.equal(await page.evaluate(() => window.completionStopped), true)
      const { question, session } = await activeQuestion(page, false, 'h02')
      const warmups = session.queue.filter(item => item.placement === 'warmup')
      assert.ok(warmups.length >= 1 && warmups.length <= 3)
      assert.ok(warmups.every(item => [...item.knowledgeIds, ...item.options ?? []].every(key => ['a', 'i', 'u', 'e', 'o'].includes(key))))
      const answer = await resolveAnswer(page, false, 'h02')
      await page.locator('.lesson .option').filter({ hasNotText: new RegExp('^' + answer + '$') }).first().tap()
      await page.getByText('答错了', { exact: true }).waitFor()
      const failedWarmup = await savedRun(page, false, 'h02')
      assert.equal(failedWarmup.stats.assessed, 0)
      assert.equal(failedWarmup.stats.firstWrong, 0)
      assert.equal(failedWarmup.reappearanceCandidates.length, 0)
      assert.equal(failedWarmup.feedback.question.id, question.id)
      assert.equal((await events()).filter(event => event.name === 'complete').length, 1)
    } else {
      await activate('返回地图')
    }

    await page.reload()
    await page.getByRole('button', { name: '再练一次' }).waitFor()
    assert.deepEqual(await events(), [])
    await activate('我的')
    await activate('设置')
    const master = page.getByRole('switch', { name: '界面音效' })
    const pronunciation = page.getByRole('switch', { name: '自动播放读音' })
    await master.uncheck()
    await page.reload()
    await master.waitFor()
    assert.equal(await master.isChecked(), false)
    assert.equal(await pronunciation.isChecked(), true)
    assert.equal(await page.getByRole('switch', { name: '答题音效' }).count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(await events(), [])
    console.log(`Chromium ${phone ? 'touch' : 'desktop'} sound sequencing, cancellation and settings passed`)
  } finally {
    await page.close()
  }
}

async function checkStudyTimer(browser, base) {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const scope = 'lesson:hiragana:h01'
  const elapsed = async () => (await (await page.request.get(`${base}/api/study/session?scope=${scope}`)).json()).session.activeMs
  try {
    await page.clock.install()
    await page.addInitScript(() => {
      window.studyVisibility = 'visible'
      Object.defineProperty(document, 'visibilityState', { get: () => window.studyVisibility })
    })
    const joined = await page.request.post(base + '/api/auth/register', { data: { username: 'study_timer', password, nickname: '用时回归' } })
    assert.equal(joined.status(), 201, await joined.text())
    const question = { id: 'h01:read:e:1', stageId: 'hiragana', lessonId: 'h01', version: 0, kind: 'read', knowledgeIds: ['e'], target: 'e', options: ['e', 'o'] }
    const saved = await page.request.put(base + '/api/study/session', { data: {
      scope, revision: 0, mutationId: 'time-start', session: { ...newRun([question], 'lesson'), activeMs: 12_000 },
    } })
    assert.equal(saved.status(), 200, await saved.text())
    await page.goto(base)
    await page.getByRole('button', { name: '继续学习' }).click()
    await page.getByRole('heading', { name: '看字选读音' }).waitFor()
    await page.clock.runFor(70_000)
    await page.evaluate(() => {
      window.studyVisibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const idle = await elapsed()
    assert.ok(idle >= 70_000 && idle <= 74_000, `Expected about 72 seconds after idle cutoff, got ${idle}`)
    await page.clock.runFor(45_000)
    assert.equal(await elapsed(), idle)
    await page.evaluate(() => {
      window.studyVisibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(9_000)
    const checkpoint = page.waitForResponse(response => response.url().endsWith('/api/study/session/time'))
    await page.getByRole('button', { name: '退出' }).click()
    assert.equal((await checkpoint).status(), 204)
    const exited = await elapsed()
    assert.ok(exited - idle >= 9_000 && exited - idle < 12_000)
    await page.clock.runFor(20_000)
    await page.reload()
    await page.getByRole('button', { name: '继续学习' }).click()
    await page.getByRole('button', { name: 'e', exact: true }).click()
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.getByRole('heading', { name: '完美通关！' }).waitFor()
    const finished = await elapsed()
    assert.ok(finished >= exited && finished - exited < 4_000)
    assert.match(await page.locator('.metric.blue strong').innerText(), /^1:2\d$/)
    console.log('Active time excludes hidden, idle and exited intervals and survives reload')
  } finally {
    await page.close()
  }
}

async function checkLegacyRound(browser, base) {
  const page = await browser.newPage()
  await page.addInitScript(mockJapaneseVoice)
  const scope = 'lesson:hiragana:h01'
  try {
    inspectErrors(page)
    await page.addInitScript(() => {
      window.startedSounds = 0
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (Math.round(this.buffer.duration * 1000) === 2370) window.startedSounds++
        return start.apply(this, args)
      }
    })
    const joined = await page.request.post(base + '/api/auth/register', {
      data: { username: 'legacy_browser', password, nickname: '旧会话回归' },
    })
    assert.equal(joined.status(), 201, await joined.text())
    const question = {
      id: 'h01:read:e:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'read', knowledgeIds: ['e'], target: 'e', options: ['e', 'o'],
    }
    const previous = {
      id: 'legacy-round', source: 'lesson', queue: [question], nextQueue: [], cursor: 0, round: 1, transition: true,
      finished: false, stats: { firstCorrect: 1, firstWrong: 1, hints: 0, retryCorrect: 0, revealed: 0, skipped: 0, assessed: 2, pending: 0 },
      pendingIds: [], hint: false, typed: '', matched: [], pairChoice: '', failedTrace: 0, feedback: null,
    }
    const save = await page.request.put(base + '/api/study/session', {
      data: { scope, revision: 0, mutationId: 'legacy-start', session: previous, event: { question, outcome: 'incorrect',
        round: 0, instanceId: '0-0', answer: 'o' } },
    })
    assert.equal(save.status(), 200, await save.text())
    await page.goto(base)
    await page.getByRole('button', { name: '继续学习', exact: true }).click()
    await page.locator('.study-result').waitFor()
    assert.equal(await page.locator('.study-result.arriving').count(), 0)
    assert.deepEqual((await page.locator('.metric strong').allTextContents()).slice(0, 2), ['2', '50%'])
    assert.equal(await page.evaluate(() => window.startedSounds), 0)
    assert.equal(await page.getByRole('button', { name: '开始巩固' }).count(), 0)
    const completed = await savedRun(page, false, 'h01')
    assert.ok(completed.finished)
    const { items } = await (await page.request.get(base + '/api/study/mistakes')).json()
    assert.equal(items.find(item => item.question.id === question.id).errors, 1)
    await page.reload()
    await page.getByRole('button', { name: '再练一次', exact: true }).click()
    assert.equal(await page.evaluate(() => window.startedSounds), 0)
    await page.locator('.lesson-progress').waitFor()
    await continueLesson(page, { failFirstChoice: true })
    const replay = await savedRun(page, false, 'h01')
    assert.ok(replay.finished)
    assert.equal(replay.stats.firstWrong, 1)
    assert.equal(replay.reappearanceLimit, 0)
    assert.equal(replay.reappearances, 0)
    assert.equal(replay.queue.length, replay.total)
  } finally {
    await page.close()
  }
}

async function checkPairing(browser, base, mode) {
  const mobile = mode === 'retry'
  const page = await browser.newPage(mobile ? devices['Pixel 7'] : { viewport: { width: 1366, height: 900 } })
  page.setDefaultTimeout(6000)
  inspectErrors(page)
  const press = locator => mobile ? locator.tap() : locator.click()
  const keys = ['a', 'i', 'u', 'e', 'o']
  const glyphs = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' }
  const pair = { id: 'h01:pair:browser', stageId: 'hiragana', lessonId: 'h01', version: 0,
    kind: 'pair', keys, options: ['o', 'e', 'i', 'a', 'u'], knowledgeIds: keys }
  const next = { ...pair, id: 'h01:read:o:1', kind: 'read', keys: undefined, target: 'o', knowledgeIds: ['o'], options: ['o', 'a'] }
  const kana = key => page.getByRole('group', { name: '假名' }).getByRole('button', { name: glyphs[key], exact: true })
  const roman = key => page.getByRole('group', { name: '罗马字' }).getByRole('button', { name: key, exact: true })
  async function match(key, option = key) {
    await press(kana(key))
    await press(roman(option))
    if (key === option) {
      await page.waitForFunction(glyph => [...document.querySelectorAll('.pair-row .right')].some(button => button.textContent.trim() === glyph), glyphs[key])
    } else {
      await page.getByText('配对错误', { exact: true }).waitFor()
      assert.equal(await page.locator('.pair-wrong').count(), 2)
      assert.equal(await page.getByRole('button', { name: '继续', exact: true }).count(), 0)
      assert.ok(await roman(option).isDisabled())
      assert.match(await kana(key).evaluate(button => getComputedStyle(button).animationName), /pair-shake/)
      await roman(option).dispatchEvent('click')
    }
  }
  try {
    await page.addInitScript(() => {
      window.pairSoundChecks = { loaded: 0, cues: [] }
      const decode = OfflineAudioContext.prototype.decodeAudioData
      OfflineAudioContext.prototype.decodeAudioData = async function (...args) {
        const buffer = await decode.apply(this, args)
        window.pairSoundChecks.loaded++
        return buffer
      }
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.pairSoundChecks.cues.push(Math.round(this.buffer.duration * 1000))
        return start.apply(this, args)
      }
    })
    const registration = await page.request.post(base + '/api/auth/register', { data: {
      username: 'pair_' + mode, password, nickname: '配对测试',
    } })
    assert.equal(registration.status(), 201, await registration.text())
    const saved = await page.request.put(base + '/api/study/session', { data: {
      scope: 'lesson:hiragana:h01', revision: 0, mutationId: 'pair-start', session: newRun([pair, next], 'lesson'),
    } })
    assert.equal(saved.status(), 200, await saved.text())
    await page.goto(base)
    await page.waitForFunction(() => window.pairSoundChecks.loaded === 4)
    await press(page.getByRole('button', { name: '继续学习' }))
    await kana('a').waitFor()
    for (const key of ['a', 'i', 'e']) await match(key)
    if (mobile) {
      const readOrder = () => page.getByRole('group', { name: '罗马字' }).getByRole('button').allTextContents()
      const order = await readOrder()
      const savedError = page.waitForResponse(response => response.url().endsWith('/api/study/session') && response.request().method() === 'PUT')
      await match('u', 'o')
      const original = await savedError
      assert.equal(original.status(), 200, await original.text())
      const duplicate = await page.request.put(original.url(), { data: original.request().postDataJSON() })
      assert.equal(duplicate.status(), 200, await duplicate.text())
      await page.reload()
      await page.waitForFunction(() => window.pairSoundChecks.loaded === 4)
      await press(page.getByRole('button', { name: '继续学习' }))
      await kana('a').waitFor()
      assert.deepEqual(await readOrder(), order)
      assert.equal(await page.locator('.pair-row .right').count(), 6)
      await match('u', 'o')
      await match('o')
      await match('u')
      assert.deepEqual((await page.evaluate(() => window.pairSoundChecks.cues)).filter(cue => cue !== 120), [410, 480, 480])
    } else if (mode === 'skip' || mode === 'reveal') {
      await press(page.getByRole('button', { name: mode === 'skip' ? '跳过' : '查看答案', exact: true }))
      if (mode === 'reveal') {
        await page.getByText('正确配对 う · u，お · o').waitFor()
        assert.equal(await page.locator('.pair-row .right').count(), 6)
      }
    } else {
      await match('u')
      await match('o')
      assert.equal((await page.evaluate(() => window.pairSoundChecks.cues)).filter(cue => cue === 480).length, 5)
    }
    if (mode !== 'skip') await press(page.getByRole('button', { name: '继续', exact: true }))
    await page.getByRole('heading', { name: '看字选读音' }).waitFor()
    const session = await savedRun(page, false, 'h01')
    const expected = { retry: [4, 1, 1], perfect: [5, 0, 0], skip: [3, 0, 0], reveal: [3, 0, 0] }[mode]
    assert.deepEqual(session.stats.pairs, { total: 5, firstCorrect: expected[0], firstWrong: expected[1], retryCorrect: expected[2] })
    assert.equal(session.stats.assessed, 1)
    assert.equal(session.queue.length, 2)
    assert.deepEqual(session.reappearanceCandidates, [])
    const { items } = await (await page.request.get(base + '/api/study/mistakes')).json()
    if (mobile) {
      assert.deepEqual(items.map(item => [item.question.target, item.lastAnswer, item.expected, item.errors, item.streak]), [['u', 'o', 'u', 2, 0]])
    } else if (mode === 'skip' || mode === 'reveal') {
      assert.deepEqual(items.map(item => item.question.target).sort(), ['o', 'u'])
      assert.ok(items.every(item => item.errors === 0 && (mode === 'skip' ? item.skips : item.reveals) === 1))
    } else assert.deepEqual(items, [])
    await press(page.getByRole('button', { name: 'o', exact: true }))
    await press(page.getByRole('button', { name: '完成', exact: true }))
    await press(page.getByRole('button', { name: '查看详情' }))
    const metrics = await page.locator('.metric strong').allTextContents()
    assert.deepEqual(metrics.slice(0, 2), ['2', Math.round((expected[0] + 1) * 100 / 6) + '%'])
    const score = Math.round(expected[0] * 20)
    await page.getByText(`${score}%（${expected[0]} / 5）`, { exact: true }).waitFor()
    if (mode === 'skip' || mode === 'reveal' || mode === 'retry') {
      await page.setViewportSize({ width: mode === 'skip' ? 320 : 390, height: 720 })
      await page.goto(base + '/practice')
      await page.getByRole('button', { name: '查看错题' }).click()
      if (mode === 'retry') await page.getByRole('button', { name: /^巩固中/ }).click()
      const row = page.locator('.mistake-row').filter({ has: page.locator('.mistake-glyph', { hasText: 'う' }) })
      await row.waitFor()
      assert.match(await row.innerText(), /第1关 · 读出第一个词/)
      const reason = mode === 'skip' ? '已跳过' : mode === 'reveal' ? '查看答案' : '2 次答错'
      assert.match(await row.innerText(), new RegExp(reason))
      assert.doesNotMatch(await row.innerText(), /H01|0 次错误/)
      await row.click()
      const detail = page.locator('.mistake-detail')
      await detail.waitFor()
      assert.equal(await detail.getByText('相关知识点', { exact: true }).count(), 0)
      assert.equal(await detail.getByText('跨日独立答对', { exact: true }).count(), 1)
      assert.equal(await detail.locator('.mastery-progress').innerText(), '0 / 3')
      assert.doesNotMatch(await detail.innerText(), /描写未通过|答错 0|提示 0|查看答案 0|跳过 0/)
      if (mode !== 'retry') assert.equal(await detail.getByText('上次错误作答', { exact: true }).count(), 0)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await page.getByRole('button', { name: '返回错题列表' }).click()
      assert.equal(await row.evaluate(el => el === document.activeElement), true)
    }
  } finally {
    await page.close()
  }
}

async function checkGradedInput(browser, base) {
  const page = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  inspectErrors(page)
  const scope = 'lesson:hiragana:h01'
  const input = { id: 'h01:input:home:browser', stageId: 'hiragana', lessonId: 'h01', version: 0,
    kind: 'input', key: 'home', knowledgeIds: ['word/home'] }
  const inputs = ['acceptable', 'corrected', 'exhausted'].map(mode => ({ ...input, id: input.id + ':' + mode }))
  const submit = page.getByRole('button', { name: '检查拼写', exact: true })
  const textbox = page.getByRole('textbox', { name: '输入罗马字' })
  const retry = page.locator('.soft-retry').getByText('请检查拼写，再试一次。', { exact: true })
  const feedback = page.locator('.study-feedback')
  const lessonProgress = page.locator('.lesson-progress')
  const outcomes = []
  page.on('request', request => {
    if (!request.url().endsWith('/api/study/session') || request.method() !== 'PUT') return
    const event = request.postDataJSON().event
    if (event) outcomes.push(event.outcome)
  })
  const library = async () => (await (await page.request.get(base + '/api/study/mistakes')).json()).items
  try {
    const registration = await page.request.post(base + '/api/auth/register', { data: {
      username: 'browser_grading', password, nickname: '输入判题测试',
    } })
    assert.equal(registration.status(), 201, await registration.text())
    const saved = await page.request.put(base + '/api/study/session', { data: {
      scope, revision: 0, mutationId: 'input-start', session: newRun(inputs, 'lesson'),
    } })
    assert.equal(saved.status(), 200, await saved.text())
    await page.goto(base)
    await page.getByRole('button', { name: '继续学习' }).tap()
    assert.equal(await page.locator('header').count(), 0, 'active study hides global navigation')
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).count(), 0, 'active study hides the tab bar')
    await page.setViewportSize({ width: 375, height: 667 })
    const narrowAction = await page.getByRole('button', { name: '检查拼写', exact: true }).boundingBox()
    assert.ok(narrowAction && narrowAction.y + narrowAction.height <= 667, 'the spelling action is visible in a 375px first view')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await textbox.evaluate(el => el === document.activeElement), false, 'mobile must not open the keyboard automatically')
    await textbox.fill('i')
    await textbox.press('Enter')
    await textbox.press('Backspace')
    await textbox.dispatchEvent('compositionstart')
    await textbox.fill('  ＩＥ  ')
    assert.equal(await submit.isEnabled(), false)
    await textbox.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    assert.equal(await feedback.count(), 0)
    assert.equal(await textbox.isEnabled(), true)
    assert.deepEqual(outcomes, [])
    await textbox.dispatchEvent('compositionend', { data: '  ＩＥ  ' })
    await textbox.press('Enter')
    await feedback.getByText('答对了！', { exact: true }).waitFor()
    const acceptable = await savedRun(page, false, 'h01')
    assert.equal(acceptable.feedback.outcome, 'acceptable')
    assert.equal(acceptable.stats.firstCorrect, 1)
    assert.deepEqual(await library(), [])
    await page.getByRole('button', { name: '继续', exact: true }).tap()
    await lessonProgress.getByText('2 / 3', { exact: true }).waitFor()

    await textbox.fill('ixe')
    await submit.tap()
    await retry.waitFor()
    assert.equal(await textbox.inputValue(), 'ixe')
    assert.equal(await feedback.count(), 0)
    assert.deepEqual(await library(), [])
    const soft = await savedRun(page, false, 'h01')
    assert.equal(soft.cursor, 1)
    assert.equal(soft.typed, 'ixe')

    const draftSaved = page.waitForResponse(response =>
      response.url().endsWith('/api/study/session/draft') && response.request().method() === 'PATCH' &&
      response.request().postDataJSON().typed === 'ix')
    await textbox.fill('ix')
    const draft = await draftSaved
    assert.equal(draft.status(), 204, await draft.text())
    await page.setViewportSize({ width: 320, height: 720 })
    await page.reload()
    await page.getByRole('button', { name: '继续学习' }).tap()
    await retry.waitFor()
    assert.equal(await textbox.inputValue(), 'ix')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await checkMobileProgress(page)
    await textbox.fill('IE')
    await submit.tap()
    await feedback.getByText('答对了！', { exact: true }).waitFor()
    const corrected = await savedRun(page, false, 'h01')
    assert.equal(corrected.feedback.immediateRetry, true)
    assert.equal(corrected.stats.firstCorrect, 1)
    assert.equal(corrected.stats.firstWrong, 1)
    assert.deepEqual(await library(), [])
    await page.getByRole('button', { name: '继续', exact: true }).tap()
    await lessonProgress.getByText('3 / 3', { exact: true }).waitFor()

    await textbox.fill('ixe')
    await submit.tap()
    await retry.waitFor()
    await textbox.fill('iee')
    await submit.tap()
    await feedback.getByText('答错了', { exact: true }).waitFor()
    await feedback.getByText('正确答案 ie', { exact: true }).waitFor()
    const exhausted = await savedRun(page, false, 'h01')
    assert.equal(exhausted.feedback.outcome, 'incorrect')
    assert.equal(exhausted.feedback.immediateRetry, true)
    assert.deepEqual((await library()).map(item => [item.question.id, item.lastAnswer, item.errors, item.lastErrorReason]),
      [[inputs[2].id, 'iee', 1, 'long_vowel']])
    assert.deepEqual(outcomes, ['acceptable', 'retry_available', 'acceptable', 'retry_available', 'incorrect'])
    await page.getByRole('button', { name: '完成', exact: true }).tap()
    await page.locator('.study-result').waitFor()
    assert.equal(await page.locator('header').count(), 1, 'result restores global navigation')
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).count(), 1, 'result restores the tab bar')
    assert.deepEqual((await page.locator('.metric strong').allTextContents()).slice(0, 2), ['3', '33%'])
    await page.getByRole('button', { name: '查看详情' }).tap()
    await page.getByRole('dialog', { name: '学习详情' }).getByText('原地重试答对', { exact: true }).waitFor()
    await page.getByRole('button', { name: '关闭详情' }).tap()
    await page.getByRole('button', { name: '返回地图' }).tap()
    await page.getByRole('button', { name: '再练一次' }).waitFor()
  } finally {
    await page.close()
  }
}

async function checkKeyboardContinuity(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  try {
    const register = await page.request.post(base + '/api/auth/register', { data: {
      username: 'keyboard_continuity', password, nickname: '键盘练习',
    } })
    assert.equal(register.status(), 201, await register.text())
    const questions = [1, 2, 3].map(i => ({ id: `h01:input:home:keyboard-${i}`, stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'input', key: 'home', knowledgeIds: ['word/home'] }))
    const resume = await page.request.put(base + '/api/study/session', { data: {
      scope: 'lesson:hiragana:h01', revision: 0, mutationId: 'keyboard-start', session: newRun(questions, 'lesson'),
    } })
    assert.equal(resume.status(), 200, await resume.text())
    await page.goto(base)
    await page.getByRole('button', { name: '继续学习' }).click()
    const input = page.getByRole('textbox', { name: '输入罗马字' })
    const focused = selector => page.waitForFunction(selector => document.activeElement?.matches(selector), selector)
    await focused('.roman-input input')
    await page.keyboard.type('ie')
    await page.keyboard.down('Enter')
    await focused('.action .primary')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    assert.equal((await savedRun(page, false, 'h01')).cursor, 0, 'holding Enter must not advance after checking')
    await page.keyboard.press('Enter')
    await focused('.roman-input input')
    await page.keyboard.type('ixe')
    await page.keyboard.press('Enter')
    await page.locator('.soft-retry').waitFor()
    await focused('.roman-input input')
    assert.equal(await input.inputValue(), 'ixe')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('ie')
    await page.keyboard.press('Enter')
    await focused('.action .primary')
    await page.keyboard.press('Enter')
    await focused('.roman-input input')
    await page.keyboard.type('zzz')
    await page.keyboard.press('Enter')
    await page.locator('.study-feedback').getByText('答错了', { exact: true }).waitFor()
    await focused('.action .primary')
    await page.keyboard.press('Enter')
    await page.locator('.study-result').waitFor()
  } finally { await page.close() }
}

async function checkSettingsNavigation(browser, base) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    await page.goto(base + '/settings')
    const nav = page.getByRole('navigation', { name: '主导航' })
    await page.getByRole('slider').focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await nav.isVisible(), true)
    await page.getByRole('switch', { name: '界面音效' }).focus()
    assert.equal(await nav.isVisible(), true)
    await page.goto(base + '/profile')
    await page.getByRole('textbox', { name: '账号' }).focus()
    assert.equal(await nav.isVisible(), false)
    await page.getByLabel('密码').focus()
    assert.equal(await nav.isVisible(), false)
    await page.getByLabel('密码').blur()
    assert.equal(await nav.isVisible(), true)
  } finally { await page.close() }
}

async function checkWebKitSettings(base) {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage(devices['iPhone 13'])
    inspectErrors(page)
    await page.goto(base + '/settings')
    const master = page.getByRole('switch', { name: '界面音效' })
    const volume = page.getByRole('slider', { name: '音效音量' })
    assert.equal(await volume.inputValue(), '60')
    assert.equal(await master.isChecked(), true)
    const layout = await volume.evaluate(input => ({ width: input.getBoundingClientRect().width, fits: document.documentElement.scrollWidth <= innerWidth }))
    assert.ok(layout.width > 80 && layout.fits)
    await volume.focus()
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).isVisible(), true)
    await master.evaluate(input => input.click())
    await page.reload()
    assert.equal(await master.isChecked(), false)
    assert.equal(await volume.count(), 0)
    assert.equal(await page.getByRole('switch', { name: '自动播放读音' }).isChecked(), true)
    console.log('WebKit iPhone 13 settings layout and persistence passed')
  } finally {
    await browser.close()
  }
}

async function checkSpellingKeyboard(page, textbox, answer) {
  const keypad = page.getByRole('group', { name: '罗马字练习键盘' })
  const keys = keypad.getByRole('button')
  assert.equal(await keys.count(), 26)
  const viewport = page.viewportSize()
  for (const width of [viewport.width, 390, 320]) {
    await page.setViewportSize({ ...viewport, width })
    const layout = await keypad.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      const rows = new Map()
      for (const key of node.querySelectorAll('button')) {
        const rect = key.getBoundingClientRect()
        const row = rows.get(rect.top) ?? []
        row.push({ left: rect.left, right: rect.right, width: rect.width, height: rect.height })
        rows.set(rect.top, row)
      }
      return { left: bounds.left, right: bounds.right, rows: [...rows.values()], overflow: document.documentElement.scrollWidth > innerWidth }
    })
    assert.equal(layout.overflow, false, `${width}px keyboard causes horizontal scrolling`)
    for (const row of layout.rows) {
      const first = row[0]
      const last = row.at(-1)
      assert.ok(Math.abs((first.left + last.right) / 2 - (layout.left + layout.right) / 2) < 1, `${width}px keyboard row is off-center`)
      for (const [index, key] of row.entries()) {
        assert.ok(key.width >= 44 && key.height >= 44, `${width}px keyboard touch target is too small`)
        if (index) assert.ok(key.left - row[index - 1].right >= 4, `${width}px keyboard keys are touching`)
      }
    }
  }
  await keypad.getByRole('button', { name: 'z', exact: true }).click()
  assert.equal(await textbox.inputValue(), 'z')
  await page.getByRole('button', { name: '退格', exact: true }).click()
  assert.equal(await textbox.inputValue(), '')
  for (const letter of answer) await keypad.getByRole('button', { name: letter, exact: true }).click()
  assert.equal(await textbox.inputValue(), answer)
  await page.getByRole('button', { name: '检查拼写', exact: true }).click()
  await page.getByText('答对了！', { exact: true }).waitFor()
  await page.setViewportSize(viewport)
}

async function continueLesson(page, { exerciseMistakes = false, practice = false, lessonId = 'h01', failFirstChoice = false } = {}) {
  let firstWrong = 0
  let retryWrong = false
  let revealed = false
  let skipped = false
  let finalWrong = false
  let intentionalMistake = false
  let normalTotal
  let previousProgress = 0
  const firstPositions = new Map()
  const wrongChoices = new Map()
  const reappeared = new Set()
  let checkedVariants = 0
  let originals = 0
  const originalExercise = question => !question.placement && question.kind !== 'word' && question.kind !== 'sentence'
  const starting = await savedRun(page, practice, lessonId)
  for (const question of starting.queue.slice(0, starting.cursor)) {
    if (originalExercise(question)) firstPositions.set(question.id, ++originals)
    if (question.placement === 'reappearance') reappeared.add(question.id)
  }
  const row = page.locator('.lesson-progress')
  for (let index = 0; index < 120; index++) {
    if (await page.getByRole('button', { name: practice ? '返回练习' : '返回地图', exact: true }).count()) {
      if (exerciseMistakes) {
        assert.equal(firstWrong, 3)
        assert.ok(retryWrong)
        assert.ok(revealed && skipped)
        assert.ok(finalWrong)
        const run = await savedRun(page, false, lessonId)
        assert.ok(run.finished)
        assert.equal(run.stats.assessed, originals)
        assert.equal(run.stats.firstWrong, 6, 'first trace failures and original mistakes count exactly once')
        assert.equal(run.stats.revealed, 1)
        assert.equal(run.stats.skipped, 1)
        const pairs = run.queue.filter(item => originalExercise(item) && item.kind === 'pair')
        const pairItems = pairs.reduce((count, item) => count + item.keys.length, 0)
        assert.equal(run.stats.firstCorrect, originals - pairs.length + pairItems - 8)
        assert.ok(reappeared.size <= Math.ceil(originals * 0.2))
        assert.ok(!reappeared.has(revealed) && !reappeared.has(skipped))
        assert.ok(checkedVariants > 0, 'the lesson included a targeted multiple-choice variation')
      }
      if (failFirstChoice) assert.ok(intentionalMistake, 'practice included a deliberately incorrect answer')
      if (practice) {
        const run = await savedRun(page, practice, lessonId)
        assert.ok(run.finished)
        assert.equal(run.cursor, run.queue.length)
        assert.equal(run.queue.length, normalTotal)
        assert.ok(run.queue.every(item => !item.placement))
      }
      return
    }
    assert.equal(await page.getByRole('button', { name: '开始巩固', exact: true }).count(), 0)
    assert.equal(await page.getByText(/巩固第\s*\d+\s*轮/).count(), 0)
    const title = await page.locator('.lesson .card h1').innerText()
    assert.equal(await page.getByRole('button', { name: '看提示', exact: true }).count(), 0)
    const cursor = await row.getAttribute('data-cursor')
    const progress = await row.locator('progress').evaluate(bar => ({ value: bar.value, max: bar.max }))
    normalTotal ??= progress.max
    assert.equal(progress.max, normalTotal)
    assert.ok(progress.value >= previousProgress, 'lesson progress should never go backwards')
    assert.ok(progress.value < progress.max, 'the progress bar cannot finish before the study run')
    previousProgress = progress.value
    const { question, course, session } = await activeQuestion(page, practice, lessonId)
    const repeated = question.placement === 'reappearance'
    const assessed = originalExercise(question)
    if (repeated) {
      assert.equal(await row.getAttribute('data-placement'), 'reappearance')
      assert.ok(!reappeared.has(question.id), 'each original question can only reappear once')
      assert.ok(originals - firstPositions.get(question.id) >= 3)
      reappeared.add(question.id)
      const original = session.queue.find(item => item.id === question.id && !item.placement)
      if (question.options?.length > 1 && original?.options) assert.notDeepEqual(question.options, original.options)
      const confused = wrongChoices.get(question.id)
      if (confused && ['listen', 'read'].includes(question.kind) && original?.options?.length > 2) {
        assert.equal(question.target, original.target)
        assert.deepEqual(question.knowledgeIds, original.knowledgeIds)
        const savedProgress = await (await page.request.get(new URL('/api/progress', page.url()).href)).json()
        const seenGuides = session.queue.slice(0, session.cursor).filter(item => item.kind === 'trace').map(item => item.key)
        const known = new Set([...(savedProgress.knowledgeByStage[question.stageId] ?? []), ...seenGuides])
        if ([original.target, confused].every(option => known.has(option))) {
          assert.deepEqual([...question.options].sort(), [original.target, confused].sort())
          assert.equal(await page.locator('.lesson .option').count(), 2)
          checkedVariants++
        } else {
          assert.deepEqual([...question.options].sort(), [...original.options].sort())
        }
      }
    } else if (assessed) {
      originals++
      firstPositions.set(question.id, originals)
    }
    if (title === '跟着描一描' || title === '先认识这个假名') {
      await page.locator('.board svg').scrollIntoViewIfNeeded()
      await drawGuide(page)
      await page.getByRole('button', { name: '检查书写', exact: true }).click()
    } else if (title === '试着拼出这个词') {
      const textbox = page.getByRole('textbox', { name: '输入罗马字' })
      const word = await page.locator('.lesson .card .big').innerText()
      const answer = { 'いえ': 'ie', 'えき': 'eki' }[word.trim()]
      assert.ok(answer, word)
      if (exerciseMistakes) await checkSpellingKeyboard(page, textbox, answer)
      else {
        await textbox.fill(answer)
        await textbox.press('Enter')
      }
    } else if (title === '把假名和读音配成对') {
      const chars = page.locator('.lesson .center').nth(0).getByRole('button')
      const readings = page.locator('.lesson .center').nth(1).getByRole('button')
      const count = await chars.count()
      for (let pair = 0; pair < count; pair++) {
        await chars.nth(pair).click()
        await readings.and(page.getByRole('button', { name: course.kana[question.keys[pair]][1], exact: true })).click()
      }
    } else if (await page.locator('.lesson .option').count()) {
      const answer = course.kana[question.target][question.kind === 'read' ? 1 : 0]
      const options = page.locator('.lesson .option')
      const final = session.cursor + 1 === session.queue.length
      if ((exerciseMistakes && ((assessed && (firstWrong < 3 || final)) || (repeated && !retryWrong)))
          || (failFirstChoice && !intentionalMistake)) {
        const wrong = options.filter({ hasNotText: new RegExp('^' + answer + '$') }).first()
        await wrong.click()
        await page.getByText('答错了', { exact: false }).waitFor()
        if (assessed) {
          const checkpoint = await savedRun(page, practice, lessonId)
          wrongChoices.set(question.id, checkpoint.feedback.answer)
        }
        intentionalMistake = true
        if (repeated) {
          retryWrong = true
          const before = await options.allTextContents()
          await page.reload()
          await page.getByRole('button', { name: '继续学习' }).click()
          await page.locator('.study-feedback').getByText('答错了', { exact: true }).waitFor()
          assert.equal(await row.getAttribute('data-cursor'), cursor)
          assert.equal(await row.getAttribute('data-placement'), 'reappearance')
          assert.deepEqual(await row.locator('progress').evaluate(bar => ({ value: bar.value, max: bar.max })), progress)
          assert.deepEqual(await options.allTextContents(), before)
        } else if (final && exerciseMistakes) {
          finalWrong = true
          assert.ok(await page.getByRole('button', { name: '完成', exact: true }).isVisible())
        } else if (exerciseMistakes) firstWrong++
        const library = await (await page.request.get(new URL('/api/study/mistakes', page.url()).href)).json()
        assert.ok(library.items.some(item => item.errors > 0), 'mistake persists before advancing')
      } else if (exerciseMistakes && assessed && !revealed) {
        await page.getByRole('button', { name: '查看答案', exact: true }).click()
        await page.getByText('已查看答案', { exact: true }).waitFor()
        revealed = question.id
      } else if (exerciseMistakes && assessed && !skipped) {
        await page.getByRole('button', { name: '跳过', exact: true }).click()
        await page.waitForFunction(value => document.querySelector('.lesson-progress')?.dataset.cursor !== value, cursor)
        skipped = question.id
        continue
      } else {
        await options.and(page.getByRole('button', { name: answer, exact: true })).click()
      }
    }
    const next = page.getByRole('button', { name: /^(继续|完成)$/ }).last()
    await next.click()
    await page.waitForFunction(value => document.querySelector('.lesson-progress')?.dataset.cursor !== value, cursor)
  }
  assert.fail('Lesson exceeded the expected number of steps')
}

async function savedRun(page, practice, lessonId) {
  const scope = practice ? 'practice' : 'lesson:hiragana:' + lessonId
  const { session } = await (await page.request.get(new URL('/api/study/session?scope=' + encodeURIComponent(scope), page.url()).href)).json()
  assert.ok(session, 'active study session missing')
  return session
}

async function activeQuestion(page, practice, lessonId) {
  const session = await savedRun(page, practice, lessonId)
  const question = session.queue[session.cursor]
  assert.ok(question, 'current question missing')
  const course = await (await page.request.get(new URL('/api/courses/' + question.stageId + '?version=' + question.version, page.url()).href)).json()
  return { question, course, session }
}

async function resolveAnswer(page, practice, lessonId) {
  const { question, course } = await activeQuestion(page, practice, lessonId)
  assert.ok(question.target, 'current multiple-choice answer missing')
  return course.kana[question.target][question.kind === 'read' ? 1 : 0]
}

async function importUpdate(app) {
  const pilot = JSON.parse(await readFile(new URL('../course/pilot.json', import.meta.url), 'utf8'))
  const [first, second] = pilot.lessons
  pilot.kana.sa = ['さ', 'sa']
  pilot.words.morning = { display: 'あさ', reading: 'あさ', input: 'あさ', zh: '早晨' }
  first.activities.splice(1, 0, { type: 'teachTrace', seconds: 20, items: ['sa'] }, {
    type: 'word', seconds: 45, word: 'morning', prompt: 'あさ 的第二拍是哪一个？', answer: 'sa', choices: ['sa', 'a'],
  })
  second.activities[0].questions.unshift(['listen', 'sa', 'sa', 'o'])
  second.activities.splice(-1, 0, { type: 'sentence', id: 'station-example', seconds: 20, text: 'えき。', zh: '车站。' })
  const manifest = { schemaVersion: 1, courseId: pilot.courseId, gradeId: 'year1', stageId: 'hiragana', version: 1,
    title: '平假名浏览器回归', knowledge: 'knowledge/kana.json', lessons: ['lessons/h01.json', 'lessons/h02.json'], assets: { 'trace/sa': 'strokes/sa.json' } }
  const zip = new ZipFile()
  for (const [path, value] of Object.entries({ 'manifest.json': manifest, 'knowledge/kana.json': { kana: pilot.kana, words: pilot.words },
    'lessons/h01.json': first, 'lessons/h02.json': second, 'strokes/sa.json': { paths: [importedTrace] }, })) zip.addBuffer(Buffer.from(JSON.stringify(value)), path)
  zip.end()
  const chunks = []
  for await (const chunk of zip.outputStream) chunks.push(chunk)
  const signedIn = await app.inject({ method: 'POST', url: '/api/auth/login', payload: admin })
  assert.equal(signedIn.statusCode, 200)
  const cookie = signedIn.headers['set-cookie'].split(';')[0]
  const imported = await app.inject({ method: 'POST', url: '/api/admin/stages/hiragana/import',
    headers: { cookie, 'content-type': 'application/zip' }, payload: Buffer.concat(chunks) })
  assert.equal(imported.statusCode, 200, imported.body)
  assert.equal(imported.json().version, 1)
}

async function checkTouchNavigation(browser, base) {
  const context = await browser.newContext(devices['Pixel 7'])
  try {
    const page = await context.newPage()
    await page.goto(base)
    await page.getByRole('heading', { name: '平假名入门' }).waitFor()
    const chartTab = page.getByRole('button', { name: '50音', exact: true })
    const nav = page.getByRole('navigation', { name: '主导航' })
    const navTop = (await nav.boundingBox()).y
    await chartTab.tap()
    await page.waitForURL('**/chart')
    await page.getByRole('heading', { name: '五十音图' }).waitFor()
    assert.equal(await chartTab.getAttribute('aria-current'), 'page')
    const style = await chartTab.evaluate(button => {
      const computed = getComputedStyle(button)
      return { filter: computed.filter, highlight: computed.webkitTapHighlightColor }
    })
    assert.deepEqual(style, { filter: 'none', highlight: 'rgba(0, 0, 0, 0)' })
    assert.equal((await nav.boundingBox()).y, navTop)
    await page.getByRole('button', { name: '首页', exact: true }).tap()
    await page.waitForURL('**/')
    await page.getByRole('heading', { name: '平假名入门' }).waitFor()
  } finally {
    await context.close()
  }
}

async function checkNavigationWithScrollbar(base) {
  const browser = await chromium.launch({
    channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome',
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--disable-features=OverlayScrollbar'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.goto(base)
    await page.addStyleTag({ content: 'html::-webkit-scrollbar { width: 15px; }' })
    await page.getByRole('button', { name: '开始学习' }).waitFor()
    const viewport = () => {
      const root = document.documentElement
      return { width: root.clientWidth, height: root.clientHeight, contentHeight: root.scrollHeight }
    }
    const home = await page.evaluate(viewport)
    assert.equal(home.contentHeight, home.height, 'the short home page needs no scrollbar')
    await page.evaluate(() => {
      const nav = document.querySelector('header nav')
      const buttons = [...nav.querySelectorAll('button')]
      const nodes = [nav, ...buttons]
      const measure = () => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return [x, y, width, height]
      })
      window.navFrames = [measure()]
      function sample() {
        window.navFrames.push(measure())
        window.navFrameId = requestAnimationFrame(sample)
      }
      window.navFrameId = requestAnimationFrame(sample)
    })
    await page.getByRole('button', { name: '50音', exact: true }).click()
    await page.waitForURL('**/chart')
    await page.getByRole('heading', { name: '五十音图' }).waitFor()
    const chart = await page.evaluate(viewport)
    assert.ok(chart.contentHeight > chart.height, 'the chart needs a scrollbar')
    assert.equal(home.width - chart.width, 15, 'a classic scrollbar narrows the document only when needed')
    await page.evaluate(() => window.scrollTo(0, 400))
    assert.ok(await page.evaluate(() => window.scrollY) > 0)
    await page.getByRole('button', { name: '首页', exact: true }).click()
    await page.waitForURL('**/')
    await page.getByRole('heading', { name: '平假名入门' }).waitFor()
    const frames = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(resolve))
      cancelAnimationFrame(window.navFrameId)
      return window.navFrames
    })
    assert.ok(frames.length > 2)
    assert.equal(frames[0][0][2], 390, 'the navigation uses the full viewport width')
    for (const frame of frames) assert.deepEqual(frame, frames[0], 'the navigation and all four buttons keep their bounds')

    await page.setViewportSize({ width: 1366, height: 640 })
    const desktopNav = page.getByRole('navigation', { name: '主导航' })
    const desktopHome = await page.evaluate(viewport)
    const desktopBounds = await desktopNav.boundingBox()
    assert.equal(desktopHome.contentHeight, desktopHome.height)
    await page.getByRole('button', { name: '50音', exact: true }).click()
    await page.getByRole('heading', { name: '五十音图' }).waitFor()
    const desktopChart = await page.evaluate(viewport)
    assert.ok(desktopChart.contentHeight > desktopChart.height)
    assert.deepEqual(await desktopNav.boundingBox(), desktopBounds)
    await page.getByRole('button', { name: '首页', exact: true }).click()
    await page.locator('.hero').waitFor()
    assert.deepEqual(await desktopNav.boundingBox(), desktopBounds)

    const register = await page.request.post(base + '/api/auth/register', {
      data: { username: 'narrow_map', password, nickname: '窄屏地图' },
    })
    assert.equal(register.status(), 201, await register.text())
    const question = { id: 'h02:trace:ka:1', stageId: 'hiragana', lessonId: 'h02', version: 0, kind: 'trace', knowledgeIds: ['ka'], key: 'ka' }
    const resume = await page.request.put(base + '/api/study/session', { data: {
      scope: 'lesson:hiragana:h02', revision: 0, mutationId: 'narrow-map', session: newRun([question], 'lesson'),
    } })
    assert.equal(resume.status(), 200, await resume.text())
    await page.setViewportSize({ width: 320, height: 710 })
    await page.reload()
    const secondLesson = page.locator('.stop').nth(1)
    await secondLesson.getByRole('button', { name: '继续学习' }).waitFor()
    const hero = await page.locator('.hero').boundingBox()
    assert.ok(Math.abs(hero.width - 320 * .92) < 1, 'short home uses the full viewport for its content')
    const actionFits = await secondLesson.evaluate(row => {
      const button = row.querySelector('.primary')
      const label = document.createRange()
      label.selectNode(button.firstChild)
      const textLines = new Set([...label.getClientRects()].map(line => line.top))
      return textLines.size === 1 && button.getBoundingClientRect().right <= row.getBoundingClientRect().right
    })
    assert.ok(actionFits, 'the continue label fits on one line inside the right-hand lesson row')
  } finally {
    await browser.close()
  }
}

async function checkGuestLicenses(browser, base) {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true })
  try {
    const page = await context.newPage()
    await page.goto(base + '/profile')
    await page.getByRole('heading', { name: '登录日和' }).waitFor()
    await page.getByRole('button', { name: '设置', exact: true }).tap()
    await page.getByRole('link', { name: '关于日和', exact: true }).tap()
    await page.waitForURL('**/settings/about')
    await page.getByRole('heading', { name: '日和', exact: true }).waitFor()
    assert.match(await page.locator('.about-brand').innerText(), /v\d+\.\d+\.\d+/)
    assert.equal(await page.locator('.about-brand use').getAttribute('href'), '#dog')
    await page.getByRole('link', { name: '开源许可与资源致谢' }).tap()
    await page.waitForURL('**/settings/about/licenses')
    await page.reload()
    await page.getByRole('heading', { name: '开源许可与资源致谢' }).waitFor()
    const card = page.getByRole('heading', { name: '字形与笔顺' }).locator('..')
    assert.match(await card.innerText(), /© Ulrich Apel.*\n+.*提取笔画路径并调整展示线宽和笔顺动画/s)
    assert.equal(await card.getByRole('link', { name: 'KanjiVG r20260714' }).getAttribute('href'), 'https://github.com/KanjiVG/kanjivg/releases/tag/r20260714')
    assert.equal(await card.getByRole('link', { name: 'CC BY-SA 3.0' }).getAttribute('href'), 'https://creativecommons.org/licenses/by-sa/3.0/')
    const creditsLink = page.getByRole('link', { name: '逐条发音来源与许可' })
    assert.equal(await creditsLink.getAttribute('href'), '/course-audio-credits.txt')
    const credits = await page.request.get(new URL('/course-audio-credits.txt', base).href)
    assert.equal(credits.status(), 200)
    const lines = await credits.text()
    for (const name of ['Fukujinzuke', 'Kanji alive', 'VOICEVOX:四国めたん']) assert.ok(lines.includes(name))
    assert.equal(await page.getByRole('link', { name: '音效来源' }).getAttribute('href'), '/sound-credits.txt')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.getByRole('link', { name: '返回关于日和' }).tap()
    await page.waitForURL('**/settings/about')
    await page.getByRole('link', { name: '返回设置' }).tap()
    await page.waitForURL('**/settings')
    await page.getByRole('button', { name: '50音', exact: true }).tap()
    await page.getByRole('button', { name: 'あ a', exact: true }).tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: '演示笔顺' }).waitFor()
    assert.equal(await dialog.getByRole('link', { name: /KanjiVG/ }).count(), 0)
  } finally {
    await context.close()
  }
}

try {
  app = await createApp({ dataDir, adminUsername: admin.username, adminPassword: admin.password })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  browser = await chromium.launch({ channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome' })
  await checkTouchNavigation(browser, base)
  await checkNavigationWithScrollbar(base)
  await checkGuestLicenses(browser, base)
  await checkStudySounds(browser, base)
  await checkStudySounds(browser, base, devices['Pixel 7'])
  await checkStudyTimer(browser, base)
  await checkLegacyRound(browser, base)
  for (const mode of ['perfect', 'retry', 'skip', 'reveal']) await checkPairing(browser, base, mode)
  await checkGradedInput(browser, base)
  await checkKeyboardContinuity(browser, base)
  await checkSettingsNavigation(browser, base)
  if (process.env.HIYORI_TEST_WEBKIT === '1') await checkWebKitSettings(base)
  await checkMapStates(browser, base)
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await desktop.newPage()
  page.setDefaultTimeout(4000)
  inspectErrors(page)
  await page.addInitScript(mockJapaneseVoice)
  await mobile.addInitScript(mockJapaneseVoice)
  await page.goto(base)
  await page.getByRole('heading', { name: '平假名入门' }).waitFor()
  const hero = page.locator('.hero')
  assert.equal(await hero.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(198, 239, 233)')
  assert.equal(await hero.locator('use').getAttribute('href'), '#land')
  await page.getByRole('button', { name: '开始学习' }).click()
  await page.getByRole('button', { name: '注册账号' }).click()
  await page.getByRole('textbox', { name: '账号' }).fill(username)
  await page.getByRole('textbox', { name: '昵称' }).fill(nickname)
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '注册', exact: true }).click()
  await page.getByRole('heading', { name: '跟着描一描' }).waitFor()
  await page.waitForFunction(() => window.utterances.length === 1 && window.utterances[0] === 'あ')
  const board = page.locator('.board svg')
  assert.equal(await page.getByRole('link', { name: /KanjiVG/ }).count(), 0)
  const box = await board.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + 65, box.y + 65)
  await page.mouse.down()
  await page.mouse.move(box.x + 125, box.y + 99, { steps: 5 })
  await page.mouse.up()
  await page.getByRole('button', { name: '撤一笔' }).click()
  assert.equal(await page.getByRole('button', { name: '撤一笔' }).isEnabled(), false)
  await page.getByRole('button', { name: '演示笔顺' }).click()
  await page.locator('.board g[stroke="#ec833d"] path').first().waitFor()
  assert.equal(await page.getByRole('button', { name: '检查书写', exact: true }).isEnabled(), false)
  await drawOffGuide(page, board)
  await page.getByRole('button', { name: '检查书写', exact: true }).click()
  await page.locator('.soft-retry').getByText(/请再描一次/).waitFor()
  await page.getByRole('button', { name: '重写', exact: true }).click()
  await drawGuide(page)
  await page.getByRole('button', { name: '检查书写' }).click()
  await page.locator('.study-feedback').getByText(/优秀|良好|通过/).waitFor()
  await page.getByRole('button', { name: '继续', exact: true }).click()
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await page.waitForFunction(() => window.utterances.join(',') === 'あ,い')
  await page.reload()
  await page.getByRole('button', { name: '继续学习' }).click()
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()

  const phone = await mobile.newPage()
  phone.setDefaultTimeout(4000)
  inspectErrors(phone)
  await phone.goto(base)
  await phone.getByRole('button', { name: '我的', exact: true }).click()
  await phone.getByRole('textbox', { name: '账号' }).fill(username)
  await phone.getByLabel('密码').fill(password)
  await phone.getByRole('button', { name: '登录', exact: true }).click()
  await phone.getByRole('heading', { name: nickname }).waitFor()
  await phone.getByRole('heading', { name: '本周打卡' }).waitFor()
  assert.equal(await phone.locator('header nav').evaluate(node => getComputedStyle(node).position), 'fixed')
  assert.equal(await phone.locator('header nav button').count(), 4)
  await phone.setViewportSize({ width: 320, height: 720 })
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 320)
  await phone.getByRole('button', { name: '首页', exact: true }).click()
  await checkMobileRoad(phone)
  await phone.setViewportSize({ width: 390, height: 844 })
  await checkMobileRoad(phone)
  await phone.setViewportSize({ width: 320, height: 720 })
  await phone.getByRole('button', { name: '继续学习' }).click()
  await phone.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await checkMobileProgress(phone)
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 320)
  await phone.getByRole('button', { name: '退出', exact: true }).click()
  await phone.getByRole('button', { name: '50音', exact: true }).click()
  const chartTabs = await phone.locator('.chart-heading button').evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().toJSON()))
  assert.equal(chartTabs[0].top, chartTabs[1].top)
  assert.equal(chartTabs[0].height, chartTabs[1].height)
  assert.ok(chartTabs[0].height >= 44)
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.getByRole('button', { name: '片假名' }).click()
  await phone.getByRole('button', { name: 'ア a', exact: true }).click()
  await phone.getByRole('dialog', { name: 'ア' }).waitFor()
  const touchBoard = await phone.getByRole('dialog').locator('.board svg').boundingBox()
  assert.ok(touchBoard)
  await phone.touchscreen.tap(touchBoard.x + 42, touchBoard.y + 42)
  assert.equal(await phone.getByRole('button', { name: '撤一笔' }).isEnabled(), true)
  await phone.getByRole('button', { name: '关闭', exact: true }).click()
  await phone.getByRole('button', { name: '练习', exact: true }).click()
  await phone.getByRole('heading', { name: '练习', exact: true }).waitFor()
  await phone.getByRole('heading', { name: '弱点强化' }).waitFor()
  await phone.getByRole('button', { name: /开始强化/ }).waitFor()

  await importUpdate(app)
  await page.reload()
  const previousCourse = page.waitForResponse(response => response.url().endsWith('/api/courses/hiragana?version=0'))
  await page.getByRole('button', { name: '继续学习' }).click()
  assert.equal((await previousCourse).status(), 200)
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await checkTraceFailure(page)
  await page.locator('.lesson-progress').getByText(/^3 \/ /).waitFor()
  await continueLesson(page, { exerciseMistakes: true })
  await page.getByRole('heading', { name: /本关完成|闯关成功|完美通关/ }).waitFor()
  await page.getByText(/首次正确率/).waitFor()
  await page.getByRole('button', { name: '返回地图' }).click()
  await page.getByRole('button', { name: /补充学习.*2 项/ }).waitFor()
  await checkMobileRoad(page)
  await page.getByRole('button', { name: '开始学习' }).click()
  await page.getByRole('heading', { name: /先认识这个假名|跟着描一描/ }).waitFor()
  assert.match(await page.locator('.lesson .card').innerText(), /さ · sa/)
  await page.locator(`.board path[d="${importedTrace}"]`).waitFor()
  await continueLesson(page, { lessonId: 'h02' })
  await page.getByRole('heading', { name: '阶段完成！' }).waitFor()
  await page.waitForFunction(() => window.utterances.includes('えき。'))
  await page.setViewportSize({ width: 390, height: 844 })
  await checkResultLayout(page)
  await page.getByRole('button', { name: '返回地图' }).click()
  const readProgress = async () => (await page.request.get(base + '/api/progress')).json()
  const firstLesson = progress => progress.lessons.find(row => row.stageId === 'hiragana' && row.lessonId === 'h01')
  const beforeSupplement = await readProgress()
  assert.equal(firstLesson(beforeSupplement).version, 0)
  assert.ok(!beforeSupplement.knowledgeIds.includes('word/morning'))
  await page.getByRole('button', { name: /补充学习.*1 项/ }).click()
  await page.getByRole('heading', { name: '读一读这个词' }).waitFor()
  assert.match(await page.locator('.lesson .card').innerText(), /あさ/)
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByRole('heading', { name: '补学完成！' }).waitFor()
  const afterSupplement = await readProgress()
  assert.deepEqual(firstLesson(afterSupplement), firstLesson(beforeSupplement))
  assert.ok(afterSupplement.knowledgeIds.includes('word/morning'))
  await checkResultLayout(page)
  await page.getByRole('button', { name: '返回地图' }).click()
  await page.locator('.stop').first().getByRole('button', { name: '再练一次' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /补充学习/ }).count(), 0)
  await page.setViewportSize({ width: 1366, height: 900 })

  await phone.setViewportSize({ width: 320, height: 720 })
  await phone.reload()
  await phone.getByRole('button', { name: /查看错题/ }).click()
  await phone.getByRole('heading', { name: '错题库', exact: true }).waitFor()
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await phone.getByRole('button', { name: '练习本页错题' }).click()
  await phone.locator('.lesson-progress').waitFor()
  await continueLesson(phone, { practice: true, failFirstChoice: true })
  await phone.getByRole('heading', { name: '复习完成！' }).waitFor()
  assert.equal((await savedRun(phone, true)).source, 'mistakes')
  await checkResultLayout(phone)
  await phone.getByRole('button', { name: '返回练习' }).tap()
  await phone.getByRole('heading', { name: '练习', exact: true }).waitFor()
  await phone.getByRole('button', { name: /开始强化/ }).click()
  await phone.locator('.lesson-progress').waitFor()
  await continueLesson(phone, { practice: true, failFirstChoice: true })
  await phone.getByRole('heading', { name: /练习完成|强化完成/ }).waitFor()
  const { session: reinforcement } = await (await phone.request.get(base + '/api/study/session?scope=practice')).json()
  assert.equal(reinforcement.source, 'weakness')
  assert.equal(reinforcement.finished, true)
  assert.ok(reinforcement.stats.firstCorrect > 0)

  await page.getByRole('button', { name: '我的', exact: true }).click()
  await page.getByRole('heading', { name: '本周打卡' }).waitFor()
  assert.equal(await page.getByText('已通关 2 关').count(), 1)
  assert.equal(await page.locator('.week .today').getByRole('img', { name: '已打卡' }).count(), 1)
  assert.deepEqual(errors, [])
  console.log('Chromium learner checks passed at 1366px, 390px and 320px, including live course replacement')
} finally {
  await browser?.close()
  await app?.close()
  await rm(dataDir, { recursive: true, force: true })
}
