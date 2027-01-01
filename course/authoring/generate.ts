import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCompatible, readCoursePackage } from '../../server/src/course-package.js'
import type { Course, CourseKnowledge, CourseManifest, Lesson } from '../../src/shared/course.js'
import { hasStandalonePronunciation } from '../../src/shared/pronunciation.js'
import { hiragana } from './hiragana.js'
import { katakana } from './katakana.js'
import type { LessonDraft } from './types.js'

const here = path.dirname(fileURLToPath(import.meta.url))
async function load<T>(relative: string): Promise<T> {
  return JSON.parse(await readFile(path.join(here, relative), 'utf8')) as T
}

type Stage = 'hiragana' | 'katakana'
const outline = await load<{ id: string; minutesPerLesson: number } & Record<Stage, Record<string, string>>>('../grade1.json')
const pilot = await load<Course>('../pilot.json')
const strokeSource = await readFile(path.join(here, '../../docs/stroke-data.js'), 'utf8')
const strokes: { paths: Record<string, string[]> } = JSON.parse(strokeSource.split('const strokeData = ')[1])
const romanRows = [
  'a i u e o', 'ka ki ku ke ko', 'sa shi su se so', 'ta chi tsu te to', 'na ni nu ne no',
  'ha hi fu he ho', 'ma mi mu me mo', 'ya yu yo', 'ra ri ru re ro', 'wa wo n',
  'ga gi gu ge go za ji zu ze zo', 'da di du de do', 'ba bi bu be bo pa pi pu pe po',
  'xtsu', '', 'xya xyu xyo', '',
]

type Activity = Lesson['activities'][number]
type Quiz = Extract<Activity, { questions: unknown }>['questions'][number]

function assemble(stage: Stage) {
  const hiraganaStage = stage === 'hiragana'
  const source = hiraganaStage ? hiragana : katakana
  const order = Object.keys(outline[stage])
  const knowledge: CourseKnowledge = { kana: {}, words: hiraganaStage ? structuredClone(pilot.words) : {} }
  const lessons: Lesson[] = hiraganaStage ? structuredClone(pilot.lessons) : []
  const cards = new Map<string, string[]>()
  const byGlyph = new Map<string, string>()
  const known: string[] = []
  assert.deepEqual([...lessons.map(lesson => lesson.id), ...source.map(draft => draft.id)], order, '草案必须按大纲覆盖所有关卡')

  for (const [index, id] of order.entries()) {
    const plan = outline[stage][id]
    const readings = (id === 'k15' ? 'long' : romanRows[index]).split(' ').filter(Boolean)
    const glyphs = ['h15', 'h17', 'k17'].includes(id) ? [] : [...plan]
    assert.equal(glyphs.length, readings.length, `${id} 的字形数与罗马字数不符`)
    const keys = glyphs.map((glyph, i) => {
      const reading = readings[i]
      const key = hiraganaStage ? reading : 'k-' + reading
      assert(!Object.hasOwn(knowledge.kana, key) && !byGlyph.has(glyph), `${id} 重复字卡 ${glyph}`)
      assert(strokes.paths[glyph]?.length, `${id} 缺少 KanjiVG 路径 ${glyph}`)
      knowledge.kana[key] = [glyph, reading]
      byGlyph.set(glyph, key)
      return key
    })
    cards.set(id, keys)
  }

  for (const [key, card] of Object.entries(hiraganaStage ? pilot.kana : {})) {
    assert.deepEqual(knowledge.kana[key], card, '保留样关字卡 ' + key)
  }
  for (const lesson of lessons) known.push(...cards.get(lesson.id)!)

  let serial = 0
  function choices(answer: string, pool: string[]) {
    const others = [...new Set(pool)].filter(key => key !== answer).slice(0, 2)
    assert(others.length >= 1, '选项数不足 ' + answer)
    const position = serial++ % (1 + others.length)
    others.splice(position, 0, answer)
    return others as [string, string, ...string[]]
  }

  function standalone(key: string) { return hasStandalonePronunciation(knowledge.kana[key][0]) }
  function question(mode: Quiz[0], target: string, pool: string[]): Quiz {
    assert(standalone(target), '需要放在词境中练习 ' + target)
    return [mode, target, ...choices(target, pool.filter(standalone))]
  }
  function lookup(glyph: string, label: string) {
    const key = byGlyph.get(glyph)
    assert(key && known.includes(key), `${label} 需先教学 ${glyph}`)
    return key
  }

  let followUp: Quiz[] = []
  for (const chapter of source) {
    const { id, title, words, input } = chapter
    const requires = order[lessons.length - 1] ? [order[lessons.length - 1]] : []
    const activities: Activity[] = []
    const newCards = cards.get(id)!
    const prior = known.filter(standalone)
    if (prior.length) {
      const review = prior.slice(-4)
      activities.push({ type: 'review', seconds: 45, questions: [question('listen', review[0], review), question('read', review.at(-1)!, review)] })
    }
    if (newCards.length) {
      const seconds = Math.min(215, Math.max(60, newCards.length * 28))
      activities.push({ type: 'teachTrace', seconds, items: newCards })
      known.push(...newCards)
    }

    const groups = chapter.contrast.split(' ').map(group => [...group].map(glyph => lookup(glyph, id)))
    const contrast = [...new Set(groups.flat())]
    const related = (key: string) => groups.filter(group => group.includes(key)).flat()
    const quizTargets = newCards.filter(standalone)
    if (!quizTargets.length) quizTargets.push(...contrast.filter(standalone).slice(0, 5))
    const pool = [...contrast, ...quizTargets, ...prior].filter(standalone)
    const quiz = (mode: Quiz[0], key: string) => question(mode, key, [...related(key), ...pool])
    const questions = quizTargets.slice(0, 3).map((key, i) => quiz(i % 2 === 0 ? 'read' : 'listen', key))
    questions.push(...followUp)
    if (input) {
      const wordDraft = words.find(word => word[0] === input)
      assert(wordDraft, `${id} 找不到输入词 ${input}`)
      assert([...wordDraft[1]].every(hasStandalonePronunciation), `${id} 输入词包含需要连写处理的字形`)
    }
    const practiceSeconds = (input ? 80 : 40) + followUp.length * 8
    activities.push({ type: 'practice', seconds: practiceSeconds, questions, ...(input ? { optionalInput: input } : {}) })

    const remaining = outline.minutesPerLesson * 60 - activities.reduce((sum, activity) => sum + activity.seconds, 0) - 30
    const wordSeconds = Math.min(58, Math.floor((remaining - 110) / words.length))
    for (const [word, display, zh, answerIndex, prompt] of words) {
      const glyphIds = [...display].map(glyph => lookup(glyph, `${id} ${word}`))
      const answer = glyphIds[answerIndex]
      assert(answer, `${id} ${word} 拼读题答案位置超出词长`)
      const entry = { display, reading: display, input: display, zh }
      if (knowledge.words[word]) assert.deepEqual(knowledge.words[word], entry, `${id} 重复使用的词条定义不同`)
      else knowledge.words[word] = entry
      activities.push({ type: 'word', seconds: wordSeconds, word, prompt, answer, answerIndex,
        choices: choices(answer, [...related(answer), ...glyphIds, ...contrast, ...pool]) })
    }
    const challenge = quizTargets.map((key, i) => quiz(i % 2 === 0 ? 'listen' : 'read', key))
    // Keep existing repeats. Defer missing directions to fixed practice, never a replaceable warmup.
    followUp = []
    for (const [i, key] of quizTargets.entries()) {
      const reverse = i % 2 === 0 ? 'read' : 'listen'
      if (quizTargets.length <= 5 || i === 0 || i === 2) challenge.push(quiz(reverse, key))
      else if (!questions.some(([kind, target]) => kind === reverse && target === key)) followUp.push(quiz(reverse, key))
    }
    activities.push({ type: 'challenge', seconds: remaining - wordSeconds * words.length, questions: challenge })
    activities.push({ type: 'summary', seconds: 30 })
    lessons.push({ id, title, requires, activities })
  }
  assert.equal(followUp.length, 0, '最后一关仍有未安排的反向题')
  return { knowledge, lessons }
}

function checkCoverage(course: Course) {
  const tested = course.lessons.flatMap(lesson => lesson.activities.flatMap(activity =>
    'questions' in activity && activity.type !== 'review' ? activity.questions.map(q => ({ lesson: lesson.id, q })) : []))
  const cards = Object.entries(course.kana).filter(([, [glyph]]) => hasStandalonePronunciation(glyph))
  const rows = cards.map(([key, [glyph]]) => {
    const matches = tested.filter(({ q }) => q[1] === key)
    const lessons = (mode: Quiz[0]) => [...new Set(matches.filter(({ q }) => q[0] === mode).map(item => item.lesson))]
    const listening = lessons('listen')
    const reading = lessons('read')
    assert(listening.length && reading.length, `「${glyph}」缺少${listening.length ? '看字选读音' : '听音选字'}`)
    const choices = new Set(matches.map(({ lesson, q }) =>
      lesson + ' ' + q.slice(2).filter(item => item !== key).map(item => course.kana[item][0]).sort().join('／')))
    return [glyph, listening.join(','), reading.join(','), [...choices].join('、')].join('\t')
  })
  console.log(`听辨与认读均覆盖 ${rows.length}/${cards.length} 张可独立发音的字卡`)
  return ['字形\t听音选字\t看字选读音\t同题干扰项'].concat(rows).join('\n') + '\n'
}

async function createStage(root: string, stage: Stage) {
  const { knowledge, lessons } = assemble(stage)
  const directory = path.join(root, stage)
  await mkdir(directory)
  await mkdir(path.join(directory, 'lessons'))
  await mkdir(path.join(directory, 'knowledge'))
  const manifest: CourseManifest = {
    schemaVersion: 1, courseId: outline.id, gradeId: 'year1', stageId: stage, version: 1,
    title: stage === 'hiragana' ? '平假名入门（待审稿）' : '片假名入门（待审稿）',
    minutesPerLesson: outline.minutesPerLesson,
    knowledge: 'knowledge/kana.json', lessons: lessons.map(lesson => `lessons/${lesson.id}.json`), assets: {},
  }
  const json = (file: string, data: unknown) => writeFile(path.join(directory, file), JSON.stringify(data, null, 2) + '\n')
  await json('manifest.json', manifest)
  await json(manifest.knowledge, knowledge)
  await Promise.all(lessons.map((lesson, i) => json(manifest.lessons[i], lesson)))
  const { course } = await readCoursePackage(directory)
  if (stage === 'hiragana') assertCompatible(pilot, course)
  console.log(`${manifest.title}：${course.lessons.length} 关，每关 ${manifest.minutesPerLesson} 分钟，${Object.keys(course.kana).length} 张字卡，${Object.keys(course.words).length} 个词条`)
  const coverage = checkCoverage(course)
  if (option === '--out') await writeFile(path.join(root, stage + '-coverage.tsv'), coverage)
}

const [option, output] = process.argv.slice(2)
if (option !== '--check' && (option !== '--out' || !output)) {
  throw new Error('用法：node --import tsx course/authoring/generate.ts --check | --out <新的输出目录>')
}
const root = option === '--check' ? await mkdtemp(path.join(tmpdir(), 'hiyori-draft-')) : path.resolve(output)
if (option === '--out') await mkdir(root)
try {
  await createStage(root, 'hiragana')
  await createStage(root, 'katakana')
  if (option === '--out') console.log(`待人工审核的草案已生成：${root}`)
} finally {
  if (option === '--check') await rm(root, { recursive: true })
}
