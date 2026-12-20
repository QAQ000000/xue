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
  const layout = () => phone.locator('.stop').evaluateAll(([first, second]) => ({
    firstHeight: first.getBoundingClientRect().height,
    secondTop: second.getBoundingClientRect().top,
  }))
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

    assert.equal(guest.firstHeight, 114)
    for (const item of [fresh, inProgress, completed, needsReview]) assert.deepEqual(item, guest)
    console.log('414px map layout', { guest, fresh, inProgress, completed, needsReview })
  } finally {
    await phone.close()
  }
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
        window.studySoundEvents.push({ name: utterance.text, at: performance.now() })
        if (utterance.text === 'う') window.studyPromptPlaying = true
        else setTimeout(() => utterance.onend?.(), 20)
      }
    })
    const registration = await page.request.post(base + '/api/auth/register', { data: { username: phone ? 'sounds_mobile' : 'sounds_desktop', password, nickname: '音效回归' } })
    assert.equal(registration.status(), 201, await registration.text())
    const questions = ['e', 'i', 'a'].map(target => ({
      id: `h01:read:${target}:1`, stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'read', knowledgeIds: [target], target, options: [target, 'o', 'u'],
    }))
    questions.push({
      id: 'h01:listen:u:1', stageId: 'hiragana', lessonId: 'h01', version: 0,
      kind: 'listen', knowledgeIds: ['u'], target: 'u', options: ['u', 'o', 'a'],
    })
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
    await activate('o')
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'い'))
    timeline = await events()
    assert.deepEqual(timeline.slice(-2).map(event => event.name), ['incorrect', 'い'])
    assert.ok(timeline.at(-1).at - timeline.at(-2).at >= 390)

    await activate('继续')
    await activate('o')
    await activate('继续')
    await page.waitForFunction(() => window.studyPromptPlaying)
    await activate('お')
    await page.getByText('答错了', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.studyPromptPlaying), true)
    assert.deepEqual((await events()).filter(event => event.name !== 'click').map(event => event.name),
      ['correct', 'え', 'incorrect', 'い', 'incorrect', 'う', 'incorrect'])
    await activate('继续')
    await activate('开始巩固')
    const beforeReveal = (await events()).length
    await activate('查看答案')
    await page.getByText('已查看答案', { exact: true }).waitFor()
    assert.deepEqual((await events()).slice(beforeReveal).map(event => event.name), ['incorrect'])
    await activate('继续')
    await activate('跳过')
    await page.getByText('3 / 3', { exact: true }).waitFor()
    const beforeFinalSkip = (await events()).length
    await activate('跳过')
    await page.getByRole('heading', { name: '本关完成！' }).waitFor()
    assert.equal(await page.locator('.study-result').evaluate(node => node.classList.contains('arriving')), Boolean(phone))
    await page.waitForFunction(() => window.studySoundEvents.some(event => event.name === 'complete'))
    timeline = await events()
    const finalCues = timeline.slice(beforeFinalSkip)
    assert.deepEqual(finalCues.map(event => event.name), ['incorrect', 'complete'])
    assert.ok(finalCues[1].at - finalCues[0].at >= 380)
    assert.equal(timeline.filter(event => event.name === 'incorrect').length, 6)
    assert.equal(timeline.filter(event => event.name === 'complete').length, 1)
    assert.equal(await page.getByRole('navigation', { name: '主导航' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '日和首页' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '继续下一关' }).isVisible(), true)
    await activate('查看详情')
    const sheet = page.getByRole('dialog', { name: '学习详情' })
    assert.equal(await sheet.getByText('待巩固 · 3 题').count(), 1)
    assert.equal(await sheet.getByText('使用提示').count(), 0)
    assert.equal(await sheet.getByText('い', { exact: true }).count(), 1)
    assert.equal(await sheet.getByText('あ', { exact: true }).count(), 1)
    assert.equal(await sheet.getByText('う', { exact: true }).count(), 1)
    await activate('关闭详情')
    assert.equal(await page.locator('.study-result').evaluate(node => node.classList.contains('arriving')), false)
    const metrics = await page.locator('.metric strong').allTextContents()
    assert.deepEqual(metrics.slice(0, 2), ['4', '25%'])
    assert.match(metrics[2], /^\d+:\d{2}$/)
    for (const width of phone ? [390, 320] : [1366]) {
      await page.setViewportSize({ width, height: phone ? 720 : 900 })
      const layout = await page.locator('.result-actions').evaluate(dock => ({
        cards: [...document.querySelectorAll('.metric')].map(card => card.getBoundingClientRect().top),
        dockBottom: dock.getBoundingClientRect().bottom,
        fits: document.documentElement.scrollWidth <= innerWidth,
        height: innerHeight,
      }))
      assert.ok(layout.fits && Math.abs(layout.height - layout.dockBottom) <= 1)
      assert.equal(new Set(layout.cards).size, 1)
      if (phone && width === 390 && process.env.HIYORI_RESULT_SCREENSHOT) await page.screenshot({ path: process.env.HIYORI_RESULT_SCREENSHOT })
    }
    if (phone) {
      await activate('继续下一关')
      await page.locator('.lesson-progress[data-lesson-id="h02"]').waitFor()
      assert.equal(await page.evaluate(() => window.completionStopped), true)
    } else {
      await activate('查看详情')
      await activate('巩固剩余题目')
      await page.getByRole('heading', { name: '看字选读音' }).waitFor()
      assert.equal(new URL(page.url()).pathname, '/practice')
      await activate('首页')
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

async function continueLesson(page, { exerciseMistakes = false, practice = false, lessonId = 'h01' } = {}) {
  let firstWrong = 0
  let retryWrong = false
  let retried = false
  let revealed = false
  let skipped = false
  let rounds = 0
  let normalTotal
  for (let index = 0; index < 120; index++) {
    if (await page.getByRole('button', { name: practice ? '返回练习' : '返回地图', exact: true }).count()) {
      if (exerciseMistakes) {
        assert.equal(firstWrong, 3)
        assert.ok(retryWrong)
        assert.ok(revealed && skipped)
        assert.equal(rounds, 2)
      }
      return
    }
    const beginRound = page.getByRole('button', { name: '开始巩固', exact: true })
    if (await beginRound.count()) {
      retried = true
      rounds++
      await beginRound.click()
      continue
    }
    const title = await page.locator('.lesson .card h1').innerText()
    assert.equal(await page.getByRole('button', { name: '看提示', exact: true }).count(), 0)
    const progress = await page.locator('.lesson-progress small').innerText()
    if (exerciseMistakes && !retried) {
      normalTotal ??= progress.match(/\/\s*(\d+)/)?.[1]
      assert.equal(progress.match(/\/\s*(\d+)/)?.[1], normalTotal)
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
      const { question, course } = await activeQuestion(page, practice, lessonId)
      const count = await chars.count()
      for (let pair = 0; pair < count; pair++) {
        await chars.nth(pair).click()
        await readings.and(page.getByRole('button', { name: course.kana[question.keys[pair]][1], exact: true })).click()
      }
    } else if (await page.locator('.lesson .option').count()) {
      const answer = await resolveAnswer(page, practice, lessonId)
      const options = page.locator('.lesson .option')
      if (exerciseMistakes && ((!retried && firstWrong < 3) || (retried && !retryWrong))) {
        const wrong = options.filter({ hasNotText: new RegExp('^' + answer + '$') }).first()
        await wrong.click()
        await page.getByText('答错了', { exact: false }).waitFor()
        if (retried) {
          retryWrong = true
          const before = await options.allTextContents()
          await page.reload()
          await page.getByRole('button', { name: '继续学习' }).click()
          await page.locator('.study-feedback').getByText('答错了', { exact: true }).waitFor()
          assert.equal(await page.locator('.lesson-progress small').innerText(), progress)
          assert.deepEqual(await options.allTextContents(), before)
        } else firstWrong++
        const library = await (await page.request.get(new URL('/api/study/mistakes', page.url()).href)).json()
        assert.ok(library.items.some(item => item.errors > 0), 'mistake persists before advancing')
      } else if (exerciseMistakes && rounds === 1 && !revealed) {
        await page.getByRole('button', { name: '查看答案', exact: true }).click()
        await page.getByText('已查看答案', { exact: true }).waitFor()
        revealed = true
      } else if (exerciseMistakes && rounds === 1 && !skipped) {
        await page.getByRole('button', { name: '跳过', exact: true }).click()
        await page.waitForFunction(value => document.querySelector('.lesson-progress small')?.textContent !== value, progress)
        skipped = true
        continue
      } else {
        await options.and(page.getByRole('button', { name: answer, exact: true })).click()
      }
    }
    const next = page.getByRole('button', { name: /^(继续|完成)$/ }).last()
    await next.click()
    await page.waitForFunction(value => document.querySelector('.lesson-progress small')?.textContent !== value, progress)
  }
  assert.fail('Lesson exceeded the expected number of steps')
}

async function activeQuestion(page, practice, lessonId) {
  const scope = practice ? 'practice' : 'lesson:hiragana:' + lessonId
  const { session } = await (await page.request.get(new URL('/api/study/session?scope=' + encodeURIComponent(scope), page.url()).href)).json()
  assert.ok(session, 'active study session missing')
  const question = session.queue[session.cursor]
  assert.ok(question, 'current question missing')
  const course = await (await page.request.get(new URL('/api/courses/' + question.stageId + '?version=' + question.version, page.url()).href)).json()
  return { question, course }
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

try {
  app = await createApp({ dataDir, adminUsername: admin.username, adminPassword: admin.password })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  browser = await chromium.launch({ channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome' })
  await checkStudySounds(browser, base)
  await checkStudySounds(browser, base, devices['Pixel 7'])
  await checkStudyTimer(browser, base)
  if (process.env.HIYORI_TEST_WEBKIT === '1') await checkWebKitSettings(base)
  await checkMapStates(browser, base)
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await desktop.newPage()
  page.setDefaultTimeout(4000)
  inspectErrors(page)
  await page.addInitScript(() => {
    window.utterances = []
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
    window.speechSynthesis.getVoices = () => [{ lang: 'ja-JP' }]
    window.speechSynthesis.speak = utterance => window.utterances.push(utterance.text)
  })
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
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.getByRole('button', { name: '检查书写', exact: true }).click()
  await page.getByText(/未通过/).waitFor()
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
  await page.getByRole('button', { name: '返回地图' }).click()
  await page.getByRole('button', { name: /补充学习.*1 项/ }).click()
  await page.getByRole('heading', { name: '读一读这个词' }).waitFor()
  assert.match(await page.locator('.lesson .card').innerText(), /あさ/)
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByRole('heading', { name: '补学完成！' }).waitFor()
  await page.getByRole('button', { name: '返回地图' }).click()

  await phone.setViewportSize({ width: 320, height: 720 })
  await phone.reload()
  await phone.getByRole('button', { name: /查看错题/ }).click()
  await phone.getByRole('heading', { name: '错题库', exact: true }).waitFor()
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await phone.goto(base + '/practice')
  await phone.getByRole('button', { name: /开始强化/ }).click()
  await continueLesson(phone, { practice: true })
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
