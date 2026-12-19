const fs = require('node:fs')
const path = require('node:path')

const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/
const errors = []
const fail = (message) => errors.push(message)

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (error) { fail(`${file}: JSON 无法读取（${error.message}）`); return null }
}

function within(root, relative) {
  const resolved = path.resolve(root, relative)
  const base = path.resolve(root) + path.sep
  return resolved.startsWith(base) ? resolved : null
}

function validateLesson(lesson, index, manifest) {
  const prefix = `lessons[${index}]`
  if (!lesson || typeof lesson !== 'object') return fail(`${prefix}: 必须是对象`)
  if (typeof lesson.id !== 'string' || !ID.test(lesson.id)) fail(`${prefix}.id: 不是稳定标识`)
  if (typeof lesson.title !== 'string' || !lesson.title.trim()) fail(`${prefix}.title: 不能为空`)
  if (!Array.isArray(lesson.activities) || !lesson.activities.length) return fail(`${prefix}.activities: 不能为空`)
  const ids = new Set()
  for (const [activityIndex, activity] of lesson.activities.entries()) {
    if (!activity || typeof activity !== 'object') { fail(`${prefix}.activities[${activityIndex}]: 必须是对象`); continue }
    if (!Number.isInteger(activity.seconds) || activity.seconds <= 0) fail(`${prefix}.activities[${activityIndex}].seconds: 必须为正整数`)
    for (const question of activity.questions || []) {
      if (!Array.isArray(question) || question.length < 4) { fail(`${prefix}: 题目格式错误`); continue }
      const [mode, answer, ...choices] = question
      if (!['listen', 'read'].includes(mode)) fail(`${prefix}: 不支持题型 ${mode}`)
      if (typeof answer !== 'string' || !choices.includes(answer) || choices.length < 2 || new Set(choices).size !== choices.length) fail(`${prefix}: 选项或答案错误`)
      choices.forEach((choice) => { if (typeof choice !== 'string') fail(`${prefix}: 选项必须是字符串`) })
    }
    if (activity.type === 'word' && typeof activity.word !== 'string') fail(`${prefix}: word 活动缺少 word`)
    if (activity.id) {
      if (ids.has(activity.id)) fail(`${prefix}: activity id 重复 ${activity.id}`)
      ids.add(activity.id)
    }
  }
  if (manifest.minutesPerLesson) {
    const seconds = lesson.activities.reduce((sum, activity) => sum + (Number(activity.seconds) || 0), 0)
    if (seconds !== manifest.minutesPerLesson * 60) fail(`${prefix}: 总时长 ${seconds}s 与清单不符`)
  }
}

function validatePackage(root) {
  errors.length = 0
  const manifestFile = within(root, 'manifest.json')
  if (!manifestFile || !fs.existsSync(manifestFile)) return { ok: false, errors: ['缺少 manifest.json'], manifest: null }
  const manifest = readJson(manifestFile)
  if (!manifest) return { ok: false, errors: [...errors], manifest: null }
  if (manifest.schemaVersion !== 1) fail('manifest.schemaVersion: 只支持 1')
  for (const field of ['courseId', 'gradeId', 'stageId']) if (typeof manifest[field] !== 'string' || !ID.test(manifest[field])) fail(`manifest.${field}: 不是稳定标识`)
  if (!Number.isInteger(manifest.version) || manifest.version < 1) fail('manifest.version: 必须是正整数')
  if (!Array.isArray(manifest.lessons) || !manifest.lessons.length) fail('manifest.lessons: 不能为空')
  const lessonIds = new Set()
  for (const relative of manifest.lessons || []) {
    const file = typeof relative === 'string' ? within(root, relative) : null
    if (!file || !file.endsWith('.json')) { fail(`manifest.lessons: 非法路径 ${relative}`); continue }
    if (!fs.existsSync(file)) { fail(`缺少课程文件 ${relative}`); continue }
    const lesson = readJson(file)
    if (lesson) {
      validateLesson(lesson, lessonIds.size, manifest)
      if (typeof lesson.id === 'string') {
        if (lessonIds.has(lesson.id)) fail(`lesson id 重复 ${lesson.id}`)
        lessonIds.add(lesson.id)
      }
    }
  }
  for (const [key, relative] of Object.entries(manifest.assets || {})) {
    if (typeof relative !== 'string' || !within(root, relative) || !fs.existsSync(within(root, relative))) fail(`缺少素材 ${key}: ${relative}`)
  }
  return { ok: errors.length === 0, errors: [...errors], manifest }
}

module.exports = { validatePackage, within }
