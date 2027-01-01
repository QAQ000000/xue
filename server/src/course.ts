import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify'
import { fromBufferPromise } from 'yauzl'
import type { Course } from '../../src/shared/course.js'
import { stableId } from '../../src/shared/course.js'
import { migrate, type AppDb } from './db.js'
import { assertCompatible, entryName, limit, PackageError, packageDigest, readCoursePackage } from './course-package.js'

type Stage = { id: string; grade_id: string; version: number; package_path: string | null }
type StoredPackage = { directory: string; digest: string; content: string }
const publicFiles = { mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', json: 'application/json' }

const pilot = JSON.parse(readFileSync(path.resolve('course/pilot.json'), 'utf8')) as Course
pilot.version = 0

function stageRecord(store: AppDb, stageId: string) {
  return store.sqlite.prepare('SELECT id, grade_id, version, package_path FROM course_stages WHERE id = ?').get(stageId) as Stage | undefined
}

function storedPackage(store: AppDb, stage: string, version: number) {
  return store.sqlite.prepare('SELECT directory, digest, content FROM course_packages WHERE stage_id = ? AND version = ?').get(stage, version) as StoredPackage | undefined
}

export function getCourse(store: AppDb, stageId: string, version?: number): Course | undefined {
  const stage = stageRecord(store, stageId)
  if (!stage) return undefined
  const selectedVersion = version ?? stage.version
  if (selectedVersion === 0 && stageId === 'hiragana') return pilot
  const row = storedPackage(store, stageId, selectedVersion)
  if (!row) return undefined
  const course = JSON.parse(row.content) as Course
  for (const key of Object.keys(course.assets)) {
    course.assets[key] = '/api/course-media/' + stageId + '/' + selectedVersion + '/' + course.assets[key]
  }
  return course
}

async function extractZip(buffer: Buffer, directory: string) {
  const files = new Set<string>()
  const names = new Set<string>()
  let expanded = 0
  try {
    const zip = await fromBufferPromise(buffer, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true })
    try {
      if (zip.entryCount > limit.files + 5) throw new PackageError('ZIP 文件数超过限制')
      for await (const entry of zip.eachEntry()) {
        const name = entry.fileName
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000
        const parent = /^(lessons|knowledge|audio|images|strokes)\/$/.test(name)
        if (names.has(name.toLowerCase()) || (!parent && !entryName.test(name))) throw new PackageError('ZIP 内含无效路径或重复文件：' + name)
        names.add(name.toLowerCase())
        if (parent && (!mode || mode === 0o040000) && entry.uncompressedSize === 0) continue
        if (mode && mode !== 0o100000) throw new PackageError('ZIP 只允许普通文件：' + name)
        expanded += entry.uncompressedSize
        if (expanded > limit.total || entry.uncompressedSize > limit.file || files.size >= limit.files) throw new PackageError('ZIP 解压大小超过限制')
        files.add(name)
        const target = path.join(directory, name)
        await mkdir(path.dirname(target), { recursive: true })
        const input = await zip.openReadStreamPromise(entry)
        const chunks: Buffer[] = []
        for await (const chunk of input) chunks.push(chunk)
        await writeFile(target, Buffer.concat(chunks), { flag: 'wx' })
      }
    } finally {
      zip.close()
    }
  } catch (error) {
    if (error instanceof PackageError) throw error
    throw new PackageError('无法读取 ZIP 文件')
  }
}

type PackageInput = { id: string; zip: Buffer }

async function preparePackage(coursesRoot: string, { id, zip }: PackageInput) {
  const temp = await mkdtemp(path.join(coursesRoot, '.incoming-'))
  try {
    await extractZip(zip, temp)
    const { manifest, course, files } = await readCoursePackage(temp)
    const digest = await packageDigest(temp, files)
    const folder = randomUUID()
    await rename(temp, path.join(coursesRoot, folder))
    return { id, folder, manifest, course, digest }
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

type PreparedPackage = Awaited<ReturnType<typeof preparePackage>>

function activatePackage(store: AppDb, { id, folder, manifest, course, digest }: PreparedPackage) {
  const stage = stageRecord(store, id)
  if (!stage) throw new PackageError('目标阶段不存在')
  if (manifest.stageId !== id || manifest.gradeId !== stage.grade_id) throw new PackageError('课程包目标年级或阶段不匹配')
  const old = storedPackage(store, id, stage.version)
  if (old?.digest === digest) return { status: 'unchanged', version: stage.version }
  if (course.version <= stage.version) throw new PackageError('更新包版本号必须高于当前版本')
  const current = getCourse(store, id)
  if (current) assertCompatible(current, course)
  const at = new Date().toISOString()
  store.sqlite.prepare('INSERT INTO course_packages (stage_id, version, directory, digest, content) VALUES (?, ?, ?, ?, ?)').run(id, course.version, folder, digest, JSON.stringify(course))
  store.sqlite.prepare('UPDATE course_stages SET package_path = ?, version = ?, lesson_count = ?, imported_at = ? WHERE id = ?').run(folder, course.version, course.lessons.length, at, id)
  return { status: 'imported', version: course.version }
}

async function installPackages(store: AppDb, inputs: PackageInput[], initialize = false) {
  const root = path.join(store.dataDir, 'courses')
  await mkdir(root, { recursive: true })
  const prepared: PreparedPackage[] = []
  let results: { status: string; version: number }[] = []
  try {
    for (const input of inputs) prepared.push(await preparePackage(root, input))
    // Both stages become visible together. Another process may have initialized the database during extraction.
    results = store.sqlite.transaction(() => {
      if (initialize && !canInitialize(store)) return []
      return prepared.map(item => activatePackage(store, item))
    }).immediate()
    return results
  } finally {
    for (const [i, item] of prepared.entries()) {
      if (results[i]?.status !== 'imported') {
        await rm(path.join(root, item.folder), { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
}

function canInitialize(store: AppDb) {
  return Boolean(store.sqlite.prepare(`
    SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM course_packages)
      AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'user')
      AND NOT EXISTS (SELECT 1 FROM course_stages WHERE version <> 0)
      AND (SELECT COUNT(*) FROM course_stages WHERE grade_id = 'year1' AND id IN ('hiragana', 'katakana')) = 2
  `).get())
}

const bundledCourses = [
  { id: 'hiragana', file: 'year1-hiragana-v2.zip', sha256: 'f2c6bde82e31ddbfafda98023d0a9861055cc5b1e1f989611fb081ba47950a1d' },
  { id: 'katakana', file: 'year1-katakana-v1.zip', sha256: 'babff8756b9fa30c93a0e0775e02d0ac9fc024fce6fd675d805573cb0235c9e8' },
]

export async function installBundledCourses(store: AppDb, directory: string) {
  if (!canInitialize(store)) return
  const inputs = await Promise.all(bundledCourses.map(async ({ id, file, sha256 }) => {
    const zip = await readFile(path.join(directory, file))
    if (createHash('sha256').update(zip).digest('hex') !== sha256) throw new PackageError('内置课程包校验失败：' + file)
    return { id, zip }
  }))
  await installPackages(store, inputs, true)
}

export function registerCourseRoutes(app: FastifyInstance, store: AppDb, requireAdmin: preHandlerAsyncHookHandler) {
  migrate(store.sqlite, 2, `
    CREATE TABLE course_packages (
      stage_id TEXT NOT NULL REFERENCES course_stages(id),
      version INTEGER NOT NULL,
      directory TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (stage_id, version)
    );
  `)
  app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: limit.zip }, (_request, body, done) => done(null, body))
  app.get('/api/courses', async () => {
    const grades = store.sqlite.prepare('SELECT id, name, position FROM course_grades ORDER BY position, id').all() as { id: string; name: string; position: number }[]
    const stages = store.sqlite.prepare(`
      SELECT id, grade_id AS gradeId, name, position, version, lesson_count AS lessonCount
      FROM course_stages WHERE version > 0 OR id = 'hiragana' ORDER BY position, id
    `).all() as { id: string; gradeId: string; lessonCount: number }[]
    return { grades: grades.map(grade => ({
      ...grade, stages: stages.filter(stage => stage.gradeId === grade.id).map(stage => stage.id === 'hiragana' && !stage.lessonCount ? { ...stage, lessonCount: pilot.lessons.length } : stage),
    })).filter(grade => grade.stages.length) }
  })
  app.get<{ Params: { stageId: string }; Querystring: { version?: string } }>('/api/courses/:stageId', async (request, reply) => {
    const version = request.query.version === undefined ? undefined : Number(request.query.version)
    if (!stableId.safeParse(request.params.stageId).success || (version !== undefined && (!/^\d+$/.test(request.query.version ?? '') || !Number.isSafeInteger(version)))) return reply.code(400).send({ error: 'invalid_course' })
    const course = getCourse(store, request.params.stageId, version)
    if (!course) return reply.code(404).send({ error: 'course_not_found' })
    return course
  })
  app.post<{ Params: { id: string }; Body: Buffer }>('/api/admin/stages/:id/import', { onRequest: requireAdmin, bodyLimit: limit.zip }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body) || !stableId.safeParse(request.params.id).success) return reply.code(400).send({ error: 'invalid_package', message: '请选择 ZIP 课程包' })
    try {
      const [result] = await installPackages(store, [{ id: request.params.id, zip: request.body }])
      return result
    } catch (error) {
      if (error instanceof PackageError) return reply.code(400).send({ error: 'invalid_package', message: error.message })
      throw error
    }
  })
  app.get<{ Params: { id: string; version: string; '*': string } }>('/api/course-media/:id/:version/*', async (request, reply) => {
    const { id, version, '*': file } = request.params
    const row = storedPackage(store, id, Number(version))
    if (!row || !entryName.test(file) || !Object.values((JSON.parse(row.content) as Course).assets).includes(file)) return reply.code(404).send({ error: 'asset_not_found' })
    const ext = path.extname(file).slice(1) as keyof typeof publicFiles
    const { createReadStream } = await import('node:fs')
    reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'public, max-age=31536000, immutable')
    return reply.type(publicFiles[ext]).send(createReadStream(path.join(store.dataDir, 'courses', row.directory, file)))
  })
}
