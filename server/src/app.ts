import fs from 'node:fs'
import path from 'node:path'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { registerAdmin } from './admin.js'
import { registerAuth, requireAdmin, type AuthOptions } from './auth.js'
import { installBundledCourses, registerCourseRoutes } from './course.js'
import { createDb } from './db.js'
import { registerStudy } from './study.js'
import { registerWeakness } from './weakness.js'
import { createStudyCalendar, registerLearning } from './learning.js'

type AppOptions = AuthOptions & {
  dataDir?: string
  bundledCourseDir?: string
  studyTimeZone?: string
  studyDate?: () => Date
  publicDir?: string
  logger?: boolean
}

export async function createApp(options: AppOptions = {}) {
  const app = Fastify({ logger: options.logger ?? false })
  const store = createDb(options.dataDir)
  app.addHook('onClose', async () => { store.sqlite.close() })
  try {
    const today = createStudyCalendar(options.studyTimeZone ?? 'Asia/Shanghai', options.studyDate)
    await registerAuth(app, store, options)
    app.get('/api', async () => ({ service: 'hiyori' }))
    app.get('/api/health', async () => ({ ok: true, service: 'hiyori' }))
    registerCourseRoutes(app, store, requireAdmin)
    if (options.bundledCourseDir) await installBundledCourses(store, options.bundledCourseDir)
    registerLearning(app, store, today)
    registerStudy(app, store, today)
    registerWeakness(app, store, today)
    registerAdmin(app, store, today)
    const publicDir = path.resolve(options.publicDir ?? path.join('dist', 'client'))
    const hasClient = fs.existsSync(path.join(publicDir, 'index.html'))
    if (hasClient) await app.register(fastifyStatic, { root: publicDir, wildcard: false })
    app.setNotFoundHandler((request, reply) => {
      const urlPath = request.url.split('?')[0]
      if (
        hasClient &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        urlPath !== '/api' && !urlPath.startsWith('/api/') &&
        !path.extname(urlPath)
      ) {
        return reply.sendFile('index.html')
      }
      return reply.code(404).send({ error: 'not_found' })
    })
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
