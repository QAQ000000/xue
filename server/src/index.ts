import fs from 'node:fs'
import { createApp } from './app.js'

if (fs.existsSync('.env')) process.loadEnvFile('.env')

const app = await createApp({
  bundledCourseDir: 'course/bundled',
  logger: true,
  adminUsername: process.env.ADMIN_USERNAME,
  adminPassword: process.env.ADMIN_PASSWORD,
  appOrigin: process.env.APP_ORIGIN,
  secureCookies: process.env.SECURE_COOKIES ? process.env.SECURE_COOKIES === '1' : undefined,
  studyTimeZone: process.env.LEARNING_TIME_ZONE,
})
try {
  await app.listen({ port: Number(process.env.PORT || 3000), host: process.env.HOST || '0.0.0.0' })
} catch (error) {
  app.log.error(error)
  await app.close()
  process.exitCode = 1
}
process.once('SIGINT', () => void app.close())
process.once('SIGTERM', () => void app.close())
