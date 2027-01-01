import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { knowledgeSchema, lessonSchema, manifestSchema, strokeSchema } from '../../src/shared/course.js'
import type { Course, CourseManifest } from '../../src/shared/course.js'
import { readingInputTokens, romanInputLimit, validChoices } from '../../src/shared/judging.js'
import { inputPairGroups } from '../../src/shared/pairing.js'
import { hasStandalonePronunciation } from '../../src/shared/pronunciation.js'

export const limit = { files: 1500, file: 16 * 1024 * 1024, total: 96 * 1024 * 1024, zip: 64 * 1024 * 1024 }
export const entryName = /^(?:manifest\.json|(?:lessons|knowledge)\/[a-z0-9_-]+\.json|audio\/[A-Za-z0-9_-]+\.(?:mp3|ogg|wav|m4a)|images\/[A-Za-z0-9_-]+\.(?:png|webp|jpe?g)|strokes\/[A-Za-z0-9_-]+\.json)$/

export class PackageError extends Error {}

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PackageError(message)
}

export async function listPackage(root: string) {
  const files: string[] = []
  let total = 0
  for (const name of await readdir(root)) {
    const fullPath = path.join(root, name)
    const entry = await lstat(fullPath)
    const names = entry.isDirectory()
      ? (await readdir(fullPath)).map(file => name + '/' + file)
      : [name]
    ensure(!entry.isDirectory() || /^(lessons|knowledge|audio|images|strokes)$/.test(name), '未知目录 ' + name)
    for (const file of names) {
      ensure(entryName.test(file), '不支持的课程包文件 ' + file)
      const stat = await lstat(path.join(root, file))
      ensure(stat.isFile(), '课程包只允许普通文件 ' + file)
      total += stat.size
      ensure(stat.size <= limit.file && total <= limit.total && files.length < limit.files, '课程包超过文件限制')
      files.push(file)
    }
  }
  return files.sort()
}

async function parseJson<T>(root: string, file: string, parser: { parse(value: unknown): T }) {
  try {
    return parser.parse(JSON.parse(await readFile(path.join(root, file), 'utf8')))
  } catch (error) {
    throw new PackageError(file + '：' + (error instanceof Error ? error.message : '无法读取 JSON'))
  }
}

export async function readCoursePackage(root: string) {
  const files = await listPackage(root)
  ensure(files.includes('manifest.json'), '缺少 manifest.json')
  const manifest = await parseJson(root, 'manifest.json', manifestSchema)
  const referenced = ['manifest.json', manifest.knowledge, ...manifest.lessons, ...Object.values(manifest.assets)]
  for (const file of referenced) ensure(files.includes(file), '缺少文件 ' + file)
  for (const file of files) ensure(referenced.includes(file), '清单未引用文件 ' + file)
  const knowledge = await parseJson(root, manifest.knowledge, knowledgeSchema)
  const lessons = await Promise.all(manifest.lessons.map(file => parseJson(root, file, lessonSchema)))
  const course: Course = { ...knowledge, lessons, courseId: manifest.courseId, version: manifest.version, assets: manifest.assets }
  validateContent(manifest, course)
  for (const file of new Set(Object.values(course.assets))) {
    if (file.startsWith('strokes/')) await parseJson(root, file, strokeSchema)
    else if (file.startsWith('audio/')) {
      ensure(hasAudioHeader(file, await readFile(path.join(root, file))), '音频格式与文件名不符或内容不完整：' + file)
    } else ensure((await lstat(path.join(root, file))).size > 0, '素材文件为空 ' + file)
  }
  return { manifest, course, files }
}

// Check the declared container, not whether every audio frame can be decoded.
function hasAudioHeader(file: string, data: Buffer) {
  const tag = (offset: number, value: string) => data.toString('latin1', offset, offset + value.length) === value
  switch (path.extname(file)) {
    case '.wav':
      return data.length > 44 && (tag(0, 'RIFF') || tag(0, 'RF64') || tag(0, 'RIFX')) &&
        tag(8, 'WAVE') && data.includes('fmt ') && data.includes('data')
    case '.ogg':
      return tag(0, 'OggS') && data[4] === 0 && data[26] > 0 && data.length > 27 + data[26]
    case '.m4a':
      return tag(4, 'ftyp') && data.includes('moov') && data.includes('mdat')
    case '.mp3': {
      // ID3v2 uses four 7-bit size bytes and may include a separate 10-byte footer.
      let frame = 0
      if (tag(0, 'ID3')) {
        const size = data.subarray(6, 10)
        if (size.length !== 4 || size.some(byte => byte >= 128)) return false
        frame = 10 + size.reduce((total, byte) => total * 128 + byte, 0)
        if (data[3] === 4 && (data[5] & 0x10)) frame += 10
      }
      if (data.length <= frame + 4) return false
      const header = data.readUInt16BE(frame)
      const sync = header >> 5
      const version = (header >> 3) & 3
      const layer = (header >> 1) & 3
      const bitrate = data[frame + 2] >> 4
      const sampleRate = (data[frame + 2] >> 2) & 3
      return sync === 0x7ff && version !== 1 && layer === 1 && bitrate !== 15 && sampleRate !== 3
    }
    default: return false
  }
}

function checkReadings(course: Course, choices: string[], label: string) {
  const readings = new Set<string>()
  for (const key of choices) {
    const [glyph, reading] = course.kana[key]
    ensure(hasStandalonePronunciation(glyph), label + '「' + glyph + '」需要放在词中练习')
    ensure(!readings.has(reading), label + '选项读音重复：' + reading)
    readings.add(reading)
  }
}

function validateContent(manifest: CourseManifest, course: Course) {
  const script = manifest.stageId === 'hiragana' ? /^[ぁ-ゖ]+$/u : manifest.stageId === 'katakana' ? /^[ぁ-ゖァ-ヺー]+$/u : null
  const glyphs = Object.values(course.kana).map(([character]) => character)
  ensure(new Set(glyphs).size === glyphs.length, '知识库中有重复字形')
  if (script) ensure(glyphs.every(character => script.test(character)), '字卡包含本阶段范围外的字形')
  const sentenceIds = course.lessons.flatMap(lesson => lesson.activities.flatMap(activity => activity.type === 'sentence' ? [activity.id] : []))
  const sentences = new Set(sentenceIds)
  ensure(sentences.size === sentenceIds.length, '例句标识重复')
  for (const [key, target] of Object.entries(course.assets)) {
    const [type, id] = key.split('/')
    const folder = ['sound', 'word', 'sentence'].includes(type) ? 'audio/' : type === 'trace' ? 'strokes/' : 'images/'
    ensure(target.startsWith(folder), '素材类型不匹配 ' + key)
    if (type === 'sound' || type === 'trace') ensure(Object.hasOwn(course.kana, id), '素材引用未知字卡 ' + key)
    if (type === 'word') ensure(Object.hasOwn(course.words, id), '素材引用未知词条 ' + key)
    if (type === 'sentence') ensure(sentences.has(id), '素材引用未知例句 ' + key)
    if (type === 'image') ensure(Object.hasOwn(course.words, id) || Object.hasOwn(course.kana, id), '图片引用未知知识点 ' + key)
  }
  const completed = new Map<string, Set<string>>()
  const lessonIds = new Set(course.lessons.map(lesson => lesson.id))
  ensure(lessonIds.size === course.lessons.length, '关卡标识重复')
  const remaining = new Map(course.lessons.map(lesson => [lesson.id, lesson]))
  const usedWords = new Set<string>()
  const taught = new Set<string>()
  while (remaining.size) {
    const ready = [...remaining.values()].filter(lesson => lesson.requires.every(dep => completed.has(dep)))
    ensure(ready.length, '关卡缺少前置依赖或存在依赖循环：' + [...remaining.keys()].join('、'))
    for (const lesson of ready) {
      const known = new Set(lesson.requires.flatMap(dep => [...completed.get(dep)!]))
      const label = '关卡 ' + lesson.id + '：'
      ensure(new Set(lesson.requires).size === lesson.requires.length, label + '前置关卡重复')
      ensure(lesson.activities.at(-1)?.type === 'summary' && lesson.activities.filter(a => a.type === 'summary').length === 1, label + '必须以一次结算结束')
      ensure(lesson.activities.length > 1, label + '结算前至少需要一个学习活动')
      if (manifest.minutesPerLesson) ensure(lesson.activities.reduce((sum, a) => sum + a.seconds, 0) === manifest.minutesPerLesson * 60, label + '用时与清单不符')
      for (const [index, activity] of lesson.activities.entries()) {
        const activityLabel = label + '活动 ' + (index + 1) + '：'
        if (activity.type === 'teachTrace') {
          ensure(new Set(activity.items).size === activity.items.length, label + '字卡重复')
          for (const id of activity.items) {
            ensure(Object.hasOwn(course.kana, id), label + '未知字卡 ' + id)
            known.add(id)
            taught.add(id)
          }
        }
        if ('questions' in activity) for (const [number, [, answer, ...choices]] of activity.questions.entries()) {
          const questionLabel = activityLabel + '第 ' + (number + 1) + ' 题：'
          ensure(validChoices(answer, choices), questionLabel + '题目答案或选项错误')
          ensure(choices.every(key => known.has(key)), questionLabel + '题目使用未教过的字卡')
          checkReadings(course, choices, questionLabel)
        }
        if (activity.type === 'sentence') {
          const available = new Set([...known].map(id => course.kana[id][0]))
          ensure([...activity.text].every(char => '、。？！・ '.includes(char) || available.has(char)), label + '例句超纲 ' + activity.id)
        }
        const wordId = activity.type === 'word' ? activity.word : 'optionalInput' in activity ? activity.optionalInput : undefined
        if (wordId) {
          ensure(Object.hasOwn(course.words, wordId), label + '未知词条 ' + wordId)
          usedWords.add(wordId)
          const word = course.words[wordId]
          const available = new Set([...known].map(id => course.kana[id][0]))
          ensure([word.display, word.reading, word.input].every(value => [...value].every(char => available.has(char))), label + '词条超纲 ' + wordId)
          if (activity.type === 'word') {
            ensure(known.has(activity.answer) && activity.choices.every(key => known.has(key)), label + '拼读题使用未教过的字卡')
            ensure(validChoices(activity.answer, activity.choices), label + '拼读题答案或选项错误')
            ensure([...word.reading][activity.answerIndex ?? 1] === course.kana[activity.answer][0], label + '拼读题答案与词条读音不符')
          } else {
            const length = readingInputTokens(course, wordId).join('').length
            ensure(length <= romanInputLimit, activityLabel + '词条 ' + wordId + ' 的罗马字答案超过 ' + romanInputLimit + ' 个字符')
            for (const keys of inputPairGroups(course, lesson, known)) checkReadings(course, keys, activityLabel + '配对题')
          }
        }
      }
      completed.set(lesson.id, known)
      remaining.delete(lesson.id)
    }
  }
  ensure(Object.keys(course.kana).every(id => taught.has(id)), '知识库中有未安排教学的字卡')
  ensure(Object.keys(course.words).every(id => usedWords.has(id)), '知识库中有未安排教学的词条')
}

export async function packageDigest(root: string, files: string[]) {
  const digest = createHash('sha256')
  for (const file of files) {
    const fileDigest = createHash('sha256')
    for await (const chunk of createReadStream(path.join(root, file))) fileDigest.update(chunk)
    digest.update(file + '\n' + fileDigest.digest('hex') + '\n')
  }
  return digest.digest('hex')
}

export function assertCompatible(oldCourse: Course, nextCourse: Course) {
  ensure(oldCourse.courseId === nextCourse.courseId, '课程标识不匹配')
  const nextLessons = new Set(nextCourse.lessons.map(lesson => lesson.id))
  const missing = [
    ...oldCourse.lessons.filter(lesson => !nextLessons.has(lesson.id)).map(lesson => '关卡 ' + lesson.id),
    ...Object.keys(oldCourse.kana).filter(id => !Object.hasOwn(nextCourse.kana, id)).map(id => '字卡 ' + id),
    ...Object.keys(oldCourse.words).filter(id => !Object.hasOwn(nextCourse.words, id)).map(id => '词条 ' + id),
  ]
  ensure(!missing.length, '更新包缺少原有内容：' + missing.join('、'))
  for (const [id, [oldGlyph]] of Object.entries(oldCourse.kana)) {
    ensure(oldGlyph === nextCourse.kana[id][0], '已有字卡标识被用于其他字形：' + id)
  }
  // 已学记录和拼写错题按词条标识关联。中文释义可修订，日语内容不能换成另一个词。
  for (const [id, before] of Object.entries(oldCourse.words)) {
    const after = nextCourse.words[id]
    ensure(before.display === after.display && before.reading === after.reading && before.input === after.input,
      '词条 ' + id + ' 的展示、读音或输入答案已更改。请保留原词，为新词使用新标识。')
  }
}
