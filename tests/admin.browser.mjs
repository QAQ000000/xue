import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'
import { ZipFile } from 'yazl'
import { readFile } from 'node:fs/promises'

const { createApp } = await tsImport('../server/src/app.ts', import.meta.url)
const { newRun } = await tsImport('../src/learn/study-run.ts', import.meta.url)
const { studyQuestions } = await tsImport('../src/learn/study-questions.ts', import.meta.url)
const credentials = { username: 'browseradmin', password: 'browser-admin-phrase-24' }
const replayTitle = '辨认五个元音，跟着范字描写并试着独立读出第一个词'

async function courseZip(version, gradeId = 'year1') {
  const pilot = JSON.parse(await readFile(new URL('../course/pilot.json', import.meta.url), 'utf8'))
  pilot.lessons[0].title = version === 1 ? replayTitle : '最新关名'
  pilot.lessons[1].title = '第二关更新后'
  const zip = new ZipFile()
  const add = (name, value) => zip.addBuffer(Buffer.from(JSON.stringify(value)), name)
  const lessons = pilot.lessons.map(lesson => 'lessons/' + lesson.id + '.json')
  add('manifest.json', {
    schemaVersion: 1, courseId: pilot.courseId, gradeId, stageId: 'hiragana',
    version, title: '平假名入门', minutesPerLesson: 10, knowledge: 'knowledge/kana.json', lessons,
  })
  add('knowledge/kana.json', { kana: pilot.kana, words: pilot.words })
  pilot.lessons.forEach((lesson, index) => add(lessons[index], lesson))
  zip.end()
  const blocks = []
  for await (const block of zip.outputStream) blocks.push(block)
  return Buffer.concat(blocks)
}

test('admin desktop and mobile work with real records and ZIP uploads', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hiyori-admin-browser-'))
  const app = await createApp({ dataDir, adminUsername: credentials.username, adminPassword: credentials.password })
  let browser
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    const account = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'testreader', password: 'a-test-password', nickname: '资料走查用户' } })
    assert.equal(account.statusCode, 201)
    const learner = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'studying', password: 'a-test-password', nickname: '在学学员' } })
    assert.equal(learner.statusCode, 201)
    const headers = { cookie: learner.headers['set-cookie'].split(';')[0] }
    const completed = await app.inject({ method: 'PUT', url: '/api/progress/h01', headers, payload: { completed: true, independentCorrect: 5, version: 0 } })
    assert.equal(completed.statusCode, 200)
    async function startLesson(lesson, key, version) {
      const queue = studyQuestions([{ kind: 'trace', key }], 'hiragana', lesson, version)
      const result = await app.inject({ method: 'PUT', url: '/api/study/session', headers, payload: {
        scope: 'lesson:hiragana:' + lesson, revision: 0, mutationId: 'start-' + lesson, session: newRun(queue, 'lesson'),
      } })
      assert.equal(result.statusCode, 200, result.body)
    }
    await startLesson('h02', 'ka', 0)
    browser = await chromium.launch({ channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome' })
    for (const [width, height] of [[1366, 900], [390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(String(error)))
      await page.goto(base + '/admin')
      await page.getByLabel('管理员账号').fill(credentials.username)
      await page.getByLabel('管理员密码').fill(credentials.password)
      await page.getByRole('button', { name: '登录后台' }).click()
      await page.getByRole('heading', { name: '课程管理' }).waitFor()
      await page.getByRole('button', { name: '新建年级' }).click()
      let dialog = page.getByRole('dialog', { name: '新建年级' })
      await dialog.getByLabel('年级名称').fill('宽度测试用长标题的年级 ' + width)
      await dialog.getByRole('button', { name: '保存' }).click()
      await page.getByText('年级已保存').waitFor()
      await page.getByText('暂无课程阶段').waitFor()
      await page.getByRole('button', { name: '新建阶段' }).click()
      dialog = page.getByRole('dialog', { name: '新建阶段' })
      await dialog.getByLabel('阶段名称').fill('留在弹窗中的修改')
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await page.getByRole('button', { name: '继续编辑' }).click()
      assert.equal(await dialog.getByLabel('阶段名称').inputValue(), '留在弹窗中的修改')
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await page.getByRole('button', { name: '放弃修改' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '新建阶段')

      const grades = page.locator('.admin-select')
      await grades.click()
      await page.getByText('一年级', { exact: true }).click()
      await page.getByRole('button', { name: '导入课程包 平假名' }).click()
      dialog = page.getByRole('dialog', { name: '导入课程包' })
      const file = dialog.getByLabel('课程包文件')
      await file.setInputFiles({ name: 'wrong.zip', mimeType: 'application/zip', buffer: await courseZip(1, 'other') })
      const importButton = dialog.getByRole('button', { name: /首次导入|导入并覆盖/ })
      await importButton.click()
      await dialog.getByText('课程包目标年级或阶段不匹配').waitFor()
      await file.setInputFiles({ name: 'hiragana.zip', mimeType: 'application/zip', buffer: await courseZip(width === 390 ? 2 : 1) })
      await importButton.click()
      await page.getByText('已导入课程包 v' + (width === 390 ? 2 : 1)).waitFor()
      await dialog.waitFor({ state: 'hidden' })
      if (width === 1366) await startLesson('h01', 'a', 1)

      await page.getByRole('button', { name: '用户管理' }).click()
      await page.waitForURL('**/admin/users')
      await page.getByRole('textbox', { name: '账号或昵称' }).fill('资料走查')
      await page.getByRole('button', { name: '查询' }).click()
      await page.getByText('共 1 位用户').waitFor()
      await page.getByRole('button', { name: '资料走查用户', exact: true }).click()
      const drawer = page.locator('.n-drawer')
      await drawer.getByText('@testreader').waitFor()
      await drawer.getByText('最近活跃').waitFor()
      await drawer.getByRole('tab', { name: '学习记录' }).click()
      await drawer.getByText('暂无学习记录。').waitFor()
      await drawer.getByRole('tab', { name: '打卡历史' }).click()
      await drawer.getByText('暂无打卡记录。').waitFor()
      await drawer.getByRole('button', { name: '关闭', exact: true }).last().click()
      await drawer.waitFor({ state: 'hidden' })
      assert.equal(await page.getByRole('textbox', { name: '账号或昵称' }).inputValue(), '资料走查')
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '资料走查用户')
      if (width === 1366) {
        await page.getByRole('button', { name: '停用 资料走查用户', exact: true }).click()
        await page.getByRole('button', { name: '停用账号', exact: true }).click()
        await page.getByText('资料走查用户 已停用。').waitFor()
        await page.getByRole('button', { name: '启用 资料走查用户', exact: true }).click()
        await page.getByRole('button', { name: '启用账号', exact: true }).click()
        await page.getByText('资料走查用户 已启用。').waitFor()
      }
      await page.getByRole('button', { name: '重置', exact: true }).click()
      await page.getByText('共 3 位用户').waitFor()
      await page.getByRole('button', { name: '在学学员', exact: true }).click()
      await drawer.getByRole('tab', { name: '学习记录' }).click()
      await drawer.getByText('平假名 · ' + replayTitle).waitFor()
      await drawer.getByText('重练中 · 已通关').waitFor()
      await drawer.getByText(/读出第一个词.*独立答对 5 项/).waitFor()
      await drawer.getByText('平假名 · 找到车站的标记').waitFor()
      await drawer.getByText('学习中', { exact: true }).waitFor()
      const records = drawer.locator('.admin-records')
      assert.equal(await records.locator('li').count(), 2)
      assert.doesNotMatch(await records.innerText(), /h01|h02|最新关名|第二关更新后|辅助答对/)
      assert.ok(await records.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
      await drawer.getByRole('button', { name: '关闭', exact: true }).last().click()
      await drawer.waitFor({ state: 'hidden' })
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '在学学员')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      assert.deepEqual(errors, [])
      await context.close()
    }
  } finally {
    await browser?.close()
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
