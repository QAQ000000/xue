import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'
import { ZipFile } from 'yazl'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const dataDir = await mkdtemp(join(tmpdir(), 'hiyori-browser-'))
const admin = { username: 'browser-admin', password: 'isolated-browser-admin' }
const username = `browser_${Date.now()}`
const password = 'isolated-browser-test'
const importedTrace = 'M18 32C48 28 62 20 87 14'
const errors = []
let app
let browser

function inspectErrors(page) {
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', entry => { if (entry.type() === 'error' && !entry.text().includes('401 (Unauthorized)')) errors.push(entry.text()) })
}

async function continueLesson(page) {
  let testedHintReload = false
  for (let index = 0; index < 60; index++) {
    if (await page.getByRole('button', { name: '返回地图' }).count()) return
    const title = await page.locator('.lesson .card h1').innerText()
    if (title === '试着拼出这个词') {
      await page.getByRole('button', { name: '查看拼写提示' }).click()
      const text = await page.locator('.lesson .notice').innerText()
      await page.getByRole('textbox', { name: '输入罗马字' }).fill(text.replaceAll(' · ', '').toLowerCase())
    } else if (title === '把假名和读音配成对') {
      const chars = page.locator('.lesson .center').nth(0).getByRole('button')
      const readings = page.locator('.lesson .center').nth(1).getByRole('button')
      const count = await chars.count()
      for (let pair = 0; pair < count; pair++) {
        await chars.nth(pair).click()
        await readings.nth(count - 1 - pair).click()
      }
    } else if (await page.getByRole('button', { name: '看提示', exact: true }).count()) {
      if (!testedHintReload) {
        testedHintReload = true
        await page.getByRole('button', { name: '看提示', exact: true }).click()
        await page.locator('.lesson .notice').waitFor()
        await page.reload()
        await page.getByRole('button', { name: '继续学习' }).click()
        assert.match(await page.locator('.lesson .notice').innerText(), /一起读|跟着读/)
      } else {
        const options = page.locator('.lesson .option')
        await options.nth(0).click()
      }
    }
    const next = page.locator('.lesson .action button.primary')
    const previous = await page.locator('.lesson-progress small').innerText()
    const saved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/progress/'))
    await next.click()
    assert.equal((await saved).status(), 200)
    await page.waitForFunction(value => document.querySelector('.lesson-progress small')?.textContent !== value, previous)
  }
  assert.fail('Lesson exceeded the expected number of steps')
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
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await desktop.newPage()
  inspectErrors(page)
  await page.goto(base)
  await page.getByRole('heading', { name: '平假名入门' }).waitFor()
  const hero = page.locator('.hero')
  assert.equal(await hero.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(198, 239, 233)')
  assert.equal(await hero.locator('use').getAttribute('href'), '#land')
  await page.getByRole('button', { name: '开始学习' }).click()
  await page.getByRole('button', { name: '注册账号' }).click()
  await page.getByRole('textbox', { name: '账号' }).fill(username)
  await page.getByRole('textbox', { name: '昵称' }).fill('浏览器验收')
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '注册', exact: true }).click()
  await page.getByRole('heading', { name: '跟着描一描' }).waitFor()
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
  await page.getByRole('button', { name: '继续', exact: true }).click()
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await page.reload()
  await page.getByRole('button', { name: '继续学习' }).click()
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()

  const phone = await mobile.newPage()
  inspectErrors(phone)
  await phone.goto(base)
  await phone.getByRole('button', { name: '我的', exact: true }).click()
  await phone.getByRole('textbox', { name: '账号' }).fill(username)
  await phone.getByLabel('密码').fill(password)
  await phone.getByRole('button', { name: '登录', exact: true }).click()
  await phone.getByRole('heading', { name: '浏览器验收' }).waitFor()
  await phone.getByRole('heading', { name: '本周打卡' }).waitFor()
  assert.equal(await phone.locator('header nav').evaluate(node => getComputedStyle(node).position), 'fixed')
  assert.equal(await phone.locator('header nav button').count(), 4)
  await phone.getByRole('button', { name: '首页', exact: true }).click()
  await phone.getByRole('button', { name: '继续学习' }).click()
  await phone.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await phone.getByRole('button', { name: '退出', exact: true }).click()
  await phone.getByRole('button', { name: '50音', exact: true }).click()
  await phone.getByRole('button', { name: '片假名' }).click()
  await phone.getByRole('button', { name: 'ア a', exact: true }).click()
  await phone.getByRole('dialog', { name: 'ア' }).waitFor()
  const touchBoard = await phone.getByRole('dialog').locator('.board svg').boundingBox()
  assert.ok(touchBoard)
  await phone.touchscreen.tap(touchBoard.x + 42, touchBoard.y + 42)
  assert.equal(await phone.getByRole('button', { name: '撤一笔' }).isEnabled(), true)
  await phone.getByRole('button', { name: '关闭', exact: true }).click()
  await phone.getByRole('button', { name: '练习', exact: true }).click()
  await phone.getByRole('button', { name: /手写描摹/ }).click()
  await phone.getByRole('heading', { name: '跟着描一描' }).waitFor()
  const practiced = phone.waitForResponse(response => response.url().endsWith('/api/events') && response.request().method() === 'POST')
  await phone.getByRole('button', { name: '完成', exact: true }).click()
  assert.equal((await practiced).status(), 200)
  await phone.getByRole('button', { name: '返回练习', exact: true }).click()
  await phone.getByRole('heading', { name: '练习', exact: true }).waitFor()

  await importUpdate(app)
  await page.reload()
  const previousCourse = page.waitForResponse(response => response.url().endsWith('/api/courses/hiragana?version=0'))
  await page.getByRole('button', { name: '继续学习' }).click()
  assert.equal((await previousCourse).status(), 200)
  await page.locator('.lesson-progress').getByText(/^2 \/ /).waitFor()
  await continueLesson(page)
  await page.getByRole('heading', { name: /读出第一个词.*已通关/ }).waitFor()
  await page.getByRole('button', { name: '返回地图' }).click()
  await page.getByRole('button', { name: /补充学习.*2 项/ }).waitFor()
  await page.getByRole('button', { name: '开始学习' }).click()
  await page.getByRole('heading', { name: '先认识这个假名' }).waitFor()
  assert.match(await page.locator('.lesson .card').innerText(), /さ · sa/)
  await page.locator(`.board path[d="${importedTrace}"]`).waitFor()
  await continueLesson(page)
  await page.getByRole('heading', { name: /找到车站的标记.*已通关/ }).waitFor()
  await page.getByRole('button', { name: '返回地图' }).click()
  await page.getByRole('button', { name: /补充学习.*1 项/ }).click()
  await page.getByRole('heading', { name: '读一读这个词' }).waitFor()
  assert.match(await page.locator('.lesson .card').innerText(), /あさ/)
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByRole('heading', { name: '补充学习完成' }).waitFor()
  await page.getByRole('button', { name: '我的', exact: true }).click()
  assert.equal(await page.getByText('已通关 2 关').count(), 1)
  assert.equal(await page.getByText('今天已打卡，明天见！').count(), 1)
  assert.deepEqual(errors, [])
  console.log('Chromium learner browser checks passed at 1366×900 and 390×844, including a live course replacement')
} finally {
  await browser?.close()
  await app?.close()
  await rm(dataDir, { recursive: true, force: true })
}
