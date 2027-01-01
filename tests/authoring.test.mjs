import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { tsImport } from 'tsx/esm/api'

const { readCoursePackage } = await tsImport('../server/src/course-package.ts', import.meta.url)
const { hasStandalonePronunciation } = await tsImport('../src/shared/pronunciation.ts', import.meta.url)

test('authored lessons assess both directions outside warmups and put target contrasts in the same question', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'hiyori-coverage-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(temp, 'draft')
  await promisify(execFile)(process.execPath, ['--import', 'tsx', 'course/authoring/generate.ts', '--out', root])
  for (const stage of ['hiragana', 'katakana']) {
    const { course } = await readCoursePackage(join(root, stage))
    const rows = (await readFile(join(root, stage + '-coverage.tsv'), 'utf8')).trim().split('\n').slice(1)
    const expected = Object.values(course.kana).map(([glyph]) => glyph).filter(hasStandalonePronunciation)
    assert.deepEqual(rows.map(row => row.split('\t')[0]), expected)
    const tested = course.lessons.flatMap(lesson => lesson.activities.flatMap(activity =>
      'questions' in activity && activity.type !== 'review' ? activity.questions.map(([mode, key, ...choices]) => ({
        lesson: lesson.id, mode, glyph: course.kana[key][0], options: choices.map(id => course.kana[id][0]),
      })) : []))
    for (const mode of ['listen', 'read']) {
      assert.deepEqual(new Set(tested.filter(q => q.mode === mode).map(q => q.glyph)), new Set(expected))
    }
    const contrasts = stage === 'hiragana' ? { h11: ['きぎ', 'すず'], h13: ['ぶぷ'] }
      : { k06: ['ソフ'], k07: ['メヌ'], k11: ['キギ', 'スズ'], k13: ['ブプ'], k17: ['シツ', 'ソンフ'] }
    for (const [id, groups] of Object.entries(contrasts)) {
      for (const group of groups) assert.ok(tested.some(q =>
        q.lesson === id && group.includes(q.glyph) && [...group].every(glyph => q.options.includes(glyph))), id + ' ' + group)
    }
    const words = course.lessons.flatMap(lesson => lesson.activities.filter(activity => activity.type === 'word'))
    const sizes = stage === 'hiragana' ? ['っつ', 'ゃや', 'ゅゆ', 'ょよ'] : ['ッツ', 'ャヤ', 'ュユ', 'ョヨ']
    for (const [target, fullSize] of sizes) {
      const items = words.filter(item => course.kana[item.answer][0] === target)
      assert.ok(items.length && items.every(item => item.choices.some(key => course.kana[key][0] === fullSize)), target)
    }
    if (stage === 'hiragana') assert.doesNotMatch(words.find(item => item.word === 'dog').prompt, /ぬ/)
  }
})
