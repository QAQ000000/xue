import { createWriteStream } from 'node:fs'
import { link, mkdtemp, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { limit, readCoursePackage } from '../server/src/course-package.js'
import { hasStandalonePronunciation } from '../src/shared/pronunciation.js'

const [command, source, output, ...extra] = process.argv.slice(2)
if (!source || extra.length || !['validate', 'pack'].includes(command) || (command === 'pack' && !output?.endsWith('.zip'))) {
  console.error('用法：npm run course:validate -- <课程包目录>，或 npm run course:pack -- <课程包目录> <输出.zip>')
  process.exitCode = 2
} else {
  try {
    const root = path.resolve(source)
    const { manifest, course, files } = await readCoursePackage(root)
    if (command === 'pack') {
      const destination = path.resolve(output)
      const temporaryDirectory = await mkdtemp(path.join(path.dirname(destination), '.hiyori-pack-'))
      const temporaryFile = path.join(temporaryDirectory, 'package.zip')
      try {
        const zip = new ZipFile()
        for (const file of files) zip.addFile(path.join(root, file), file)
        zip.end()
        await pipeline(zip.outputStream, createWriteStream(temporaryFile, { flags: 'wx' }))
        if ((await stat(temporaryFile)).size > limit.zip) throw new Error('ZIP 超过 64 MiB')
        await link(temporaryFile, destination)
      } finally {
        await rm(temporaryDirectory, { recursive: true, force: true })
      }
      console.log('已打包 ' + destination)
    }
    console.log(manifest.gradeId + '/' + manifest.stageId + ' v' + manifest.version + ' 验证通过，共 ' + course.lessons.length + ' 关')
    const pending = [
      ...Object.entries(course.kana).filter(([id, [glyph]]) => hasStandalonePronunciation(glyph) && !course.assets['sound/' + id]),
      ...Object.keys(course.words).filter(id => !course.assets['word/' + id]),
      ...course.lessons.flatMap(lesson => lesson.activities
        .flatMap(activity => activity.type === 'sentence' && !course.assets['sentence/' + activity.id] ? [activity.id] : [])),
    ]
    if (pending.length) console.log('缺少 ' + pending.length + ' 项正式录音，试玩可用浏览器日语语音。')
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
