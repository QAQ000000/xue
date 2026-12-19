#!/usr/bin/env node
const path = require('node:path')
const { validatePackage } = require('../course/package.cjs')

const root = path.resolve(process.argv[2] || '.')
const result = validatePackage(root)
if (result.ok) {
  console.log(`课程包校验通过：${result.manifest.courseId}/${result.manifest.stageId} v${result.manifest.version}`)
} else {
  console.error('课程包校验失败')
  result.errors.forEach((message) => console.error(`- ${message}`))
  process.exitCode = 1
}
