import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { AppDb } from './db.js'
import { sessions, users } from './schema.js'

export const userProfileFields = {
  id: users.id,
  username: users.username,
  nickname: users.nickname,
  role: users.role,
  disabled: users.disabled,
  createdAt: users.createdAt,
  lastSeenAt: users.lastSeenAt,
}

type UserProfile = Pick<typeof users.$inferSelect, keyof typeof userProfileFields>

declare module 'fastify' {
  interface FastifyRequest {
    user: UserProfile | null
  }
}

const credentials = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,32}$/),
  password: z.string().min(8).max(128),
})
const registration = credentials.extend({ nickname: z.string().trim().min(1).max(32) })
const sessionLifetime = 30 * 24 * 60 * 60
const cookieName = 'hiyori_session'

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return salt.toString('hex') + ':' + key.toString('hex')
}

async function verifyPassword(password: string, stored?: string) {
  const [salt, key] = stored
    ? stored.split(':').map(part => Buffer.from(part, 'hex'))
    : [Buffer.alloc(16), Buffer.alloc(64)]
  const candidate = await derive(password, salt)
  return timingSafeEqual(candidate, key) && Boolean(stored)
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function readToken(request: FastifyRequest) {
  const entry = request.headers.cookie?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(cookieName + '='))
  const token = entry?.slice(cookieName.length + 1)
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined
}

function setSessionCookie(reply: FastifyReply, token: string, maxAge: number, secure: boolean) {
  const attributes = [cookieName + '=' + token, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + maxAge]
  if (secure) attributes.push('Secure')
  reply.header('Set-Cookie', attributes.join('; '))
}

export async function requireUser(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) return reply.code(401).send({ error: 'unauthorized' })
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) return reply.code(401).send({ error: 'unauthorized' })
  if (request.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
}

async function initializeAdmin({ db }: AppDb, username?: string, password?: string) {
  if (!username && !password) return
  if (!username || !password || password.length < 12) {
    throw new Error('ADMIN_USERNAME and ADMIN_PASSWORD must be set together. ADMIN_PASSWORD requires 12 or more characters.')
  }
  const input = credentials.parse({ username, password })
  const existing = db.select({ role: users.role }).from(users).where(eq(users.username, input.username)).get()
  if (existing?.role === 'admin') return
  if (existing) throw new Error('ADMIN_USERNAME belongs to an existing learner account.')
  const timestamp = new Date().toISOString()
  db.insert(users).values({
    username: input.username,
    nickname: '管理员',
    passwordHash: await hashPassword(password),
    role: 'admin',
    createdAt: timestamp,
    lastSeenAt: timestamp,
  }).run()
}

export interface AuthOptions {
  adminUsername?: string
  adminPassword?: string
  appOrigin?: string
  secureCookies?: boolean
}

export async function registerAuth(app: FastifyInstance, appDb: AppDb, options: AuthOptions = {}) {
  const { db } = appDb
  const appOrigin = options.appOrigin ? new URL(options.appOrigin).origin : undefined
  const secure = options.secureCookies ?? appOrigin?.startsWith('https:') ?? false
  await initializeAdmin(appDb, options.adminUsername, options.adminPassword)
  db.delete(sessions).where(lte(sessions.expiresAt, new Date().toISOString())).run()
  app.decorateRequest('user', null)
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      const allowedOrigin = appOrigin ?? request.protocol + '://' + request.host
      if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== allowedOrigin)) {
        return reply.code(403).send({ error: 'invalid_origin' })
      }
    }
    const token = readToken(request)
    if (!token) return
    request.user = db.select(userProfileFields).from(sessions).innerJoin(users, eq(sessions.userId, users.id)).where(and(
      eq(sessions.tokenHash, hashToken(token)),
      gt(sessions.expiresAt, new Date().toISOString()),
      eq(users.disabled, false),
    )).get() ?? null
    if (request.user) reply.header('Cache-Control', 'no-store')
  })

  function beginSession(user: UserProfile, request: FastifyRequest, reply: FastifyReply) {
    const token = randomBytes(32).toString('base64url')
    const old = readToken(request)
    db.transaction(tx => {
      tx.delete(sessions).where(lte(sessions.expiresAt, new Date().toISOString())).run()
      if (old) tx.delete(sessions).where(eq(sessions.tokenHash, hashToken(old))).run()
      tx.insert(sessions).values({
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + sessionLifetime * 1000).toISOString(),
      }).run()
    })
    setSessionCookie(reply, token, sessionLifetime, secure)
    reply.header('Cache-Control', 'no-store')
  }

  let activeAuth = 0
  const authAttempts = new Map<string, { count: number; until: number }>()
  function allowAuth(ip: string) {
    const now = Date.now()
    if (activeAuth >= 8) return false
    if (authAttempts.size >= 1024) {
      for (const [key, value] of authAttempts) {
        if (value.until <= now) authAttempts.delete(key)
      }
      if (!authAttempts.has(ip) && authAttempts.size >= 1024) return false
    }
    const current = authAttempts.get(ip)
    const entry = current && current.until > now ? current : { count: 0, until: now + 60_000 }
    if (entry.count >= 15) return false
    entry.count++
    authAttempts.set(ip, entry)
    return true
  }

  app.post('/api/auth/register', async (request, reply) => {
    const input = registration.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_registration', details: input.error.flatten().fieldErrors })
    if (!allowAuth(request.ip)) return reply.code(429).send({ error: 'too_many_auth_attempts' })
    const { username, password, nickname } = input.data
    const timestamp = new Date().toISOString()
    activeAuth++
    try {
      const passwordHash = await hashPassword(password)
      const user = db.insert(users).values({ username, nickname, passwordHash, createdAt: timestamp, lastSeenAt: timestamp })
        .onConflictDoNothing({ target: users.username }).returning(userProfileFields).get()
      if (!user) return reply.code(409).send({ error: 'username_exists' })
      beginSession(user, request, reply)
      return reply.code(201).send(user)
    } finally {
      activeAuth--
    }
  })

  app.post('/api/auth/login', async (request, reply) => {
    const input = credentials.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_credentials' })
    if (!allowAuth(request.ip)) return reply.code(429).send({ error: 'too_many_auth_attempts' })
    activeAuth++
    try {
      const stored = db.select().from(users).where(eq(users.username, input.data.username)).get()
      if (!(await verifyPassword(input.data.password, stored?.passwordHash)) || !stored || stored.disabled) {
        return reply.code(401).send({ error: 'invalid_credentials' })
      }
      const user = db.update(users).set({ lastSeenAt: new Date().toISOString() })
        .where(and(eq(users.id, stored.id), eq(users.disabled, false))).returning(userProfileFields).get()
      if (!user) return reply.code(401).send({ error: 'invalid_credentials' })
      beginSession(user, request, reply)
      return user
    } finally {
      activeAuth--
    }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    const token = readToken(request)
    if (token) db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run()
    setSessionCookie(reply, '', 0, secure)
    return { ok: true }
  })
}
