#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { validatePackage } = require('../course/package.cjs')

function copyPackage(source, destination) {
  const result = validatePackage(source)
  if (!result.ok) throw new Error(result.errors.join('\n'))
  const target = path.resolve(destination, result.manifest.courseId, result.manifest.stageId)
  const currentManifest = path.join(target, 'manifest.json')
  if (fs.existsSync(currentManifest)) {
    try {
      const current = JSON.parse(fs.readFileSync(currentManifest, 'utf8'))
      if (Number.isInteger(current.version) && current.version >= result.manifest.version) {
        throw new Error(`目标课程已是 v${current.version}，拒绝重复或降级导入 v${result.manifest.version}`)
      }
    } catch (error) {
      if (error.message.startsWith('目标课程已是')) throw error
    }
  }
  const temp = `${target}.incoming-${process.pid}`
  fs.rmSync(temp, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(source, temp, { recursive: true, errorOnExist: true })
  try {
    fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(temp, target)
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true })
    throw error
  }
  return target
}

if (require.main === module) {
  const [source, destination = 'data/courses'] = process.argv.slice(2)
  if (!source) { console.error('用法：node scripts/course-import.cjs <课程包目录> [目标目录]'); process.exitCode = 2 }
  else {
    try { console.log(`课程包已导入：${copyPackage(path.resolve(source), path.resolve(destination))}`) }
    catch (error) { console.error(`导入失败，原课程未切换\n${error.message}`); process.exitCode = 1 }
  }
}

module.exports = { copyPackage }
