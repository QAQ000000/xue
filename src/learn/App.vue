<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import { routerKey } from 'vue-router'
import Icon from './Icon.vue'
import LearnArt from './LearnArt.vue'
import StrokeBoard from './StrokeBoard.vue'
import { api, ApiError, type Grade, type Progress, type User } from './api'
import type { Course, Lesson } from '../shared/course'
import { buildSteps, chart, isQuiz, lessonCards, newAttempt, strokePaths, supplementSteps, type Attempt, type Step } from './model'
import { isCorrectChoice } from '../shared/judging'
import { hasStandalonePronunciation } from '../shared/pronunciation'
import { handwritingGrade, HANDWRITING_PASS } from '../shared/handwriting'
import type { StudyQuestion, StudyMistake } from '../shared/study'
import { studyQuestions } from './study-questions'

type Tab = 'home' | 'chart' | 'practice' | 'profile'
type Drill = 'trace' | 'listen' | 'pair'
const routes: Record<Tab, string> = { home: '/', chart: '/chart', practice: '/practice', profile: '/profile' }
const router = inject(routerKey, undefined)
function tabFor(path?: string): Tab {
  return (Object.keys(routes) as Tab[]).find(page => routes[page] === path) ?? 'home'
}
const tabs = [
  { page: 'home', icon: 'home', label: '首页' },
  { page: 'chart', icon: 'grid', label: '50音' },
  { page: 'practice', icon: 'pen', label: '练习' },
  { page: 'profile', icon: 'user', label: '我的' },
] as const
const drills = [
  { mode: 'trace', icon: 'pen', label: '手写描摹', description: '跟着笔顺慢慢写' },
  { mode: 'listen', icon: 'sound', label: '听音选字', description: '听一听，选出对应假名' },
  { mode: 'pair', icon: 'pair', label: '假名配对', description: '把假名和读音连起来' },
] as const

const tab = ref<Tab>(tabFor(router?.currentRoute.value.path))
const user = ref<User | null>(null)
const progress = ref<Progress>({ lessons: [], knowledgeByStage: {} })
const grades = ref<Grade[]>([])
const stageId = ref('hiragana')
const course = ref<Course>()
const updatedCourse = ref(false)
const runCourse = ref<Course>()
const lesson = ref<Lesson>()
const run = ref<Attempt>()
const result = ref(false)
const launchAfterLogin = ref<string>()
const registering = ref(false)
const username = ref('')
const password = ref('')
const nickname = ref('')
const error = ref('')
const loadError = ref('')
const loading = ref(true)
const busy = ref(false)
const katakana = ref(false)
const lookup = ref<{ request: number; glyph: string; reading: string; sound?: string; trace?: string }>()
const lookupDialog = ref<HTMLDialogElement>()
const pairChoice = ref('')
const pairNote = ref('')
const audioNote = ref('')
const typingNote = ref('')
const traceBoard = ref<InstanceType<typeof StrokeBoard>>()
const traceScore = ref<number | null>(null)
const traceAttempts = ref(0)
const tracePassed = ref(false)
const autoPronounce = ref(true)
const mistakes = ref<StudyMistake[]>([])
const mistakeCounts = ref({ pending: 0, consolidating: 0, mastered: 0 })
const weaknessQuestions = ref<StudyQuestion[]>([])
const studyRevision = ref(0)
const studyScope = ref('')
const remoteTrace = ref<Record<string, string[]>>({})
let audio: HTMLAudioElement | undefined
let voiceGeneration = 0
let lookupRequest = 0

const sections = computed(() => grades.value.flatMap(grade => grade.stages.map(stage => ({ ...stage, grade: grade.name }))))
const stage = computed(() => sections.value.find(item => item.id === stageId.value))
const stageName = computed(() => stage.value?.name ?? '平假名')
const completed = computed(() => progress.value.lessons.filter(row => row.stageId === stageId.value && row.completed).map(row => row.lessonId))
const known = computed(() => progress.value.knowledgeByStage[stageId.value] ?? [])
const knownCards = computed(() => known.value.filter(key => course.value?.kana[key]))
const standaloneCards = computed(() => knownCards.value.filter(key => hasStandalonePronunciation(course.value!.kana[key][0])))
const activeCourse = computed(() => runCourse.value ?? course.value)
const current = computed(() => run.value && !result.value ? run.value.steps[run.value.index] : undefined)
const quiz = computed(() => current.value && isQuiz(current.value) ? current.value : undefined)
const card = computed(() => current.value?.kind === 'trace' ? activeCourse.value?.kana[current.value.key] : undefined)
const traceAsset = computed(() => current.value?.kind === 'trace' ? activeCourse.value?.assets[`trace/${current.value.key}`] : undefined)
const lookupAsset = computed(() => lookup.value?.trace)
const traceGuide = computed(() => pathsFor(card.value?.[0], traceAsset.value))
const lookupGuide = computed(() => pathsFor(lookup.value?.glyph, lookupAsset.value))
const wordImage = computed(() => {
  const step = current.value
  if (!step) return
  const key = step.kind === 'word' || step.kind === 'input' ? step.key : step.kind === 'beat' ? step.word : undefined
  return key ? activeCourse.value?.assets[`image/${key}`] : undefined
})
const currentWord = computed(() => {
  const step = current.value
  if (!step) return
  if (step.kind === 'word' || step.kind === 'input') return activeCourse.value?.words[step.key]
  if (step.kind === 'beat' && step.word) return activeCourse.value?.words[step.word]
})
const expected = computed(() => [...(currentWord.value?.input ?? '')].map(glyph => Object.values(activeCourse.value?.kana ?? {}).find(item => item[0] === glyph)?.[1] ?? glyph).join(''))
const keys = computed(() => [...new Set(`aiueo${expected.value}`)])
const canContinue = computed(() => {
  if (!run.value || !current.value) return false
  if (quiz.value) return run.value.selected !== null
  if (current.value.kind === 'pair') return run.value.matched.length === current.value.keys.length
  if (current.value.kind === 'input') return run.value.typed === expected.value
  if (current.value.kind === 'trace' && lesson.value) return tracePassed.value
  return true
})

const dates = computed(() => {
  if (!user.value) return []
  const base = new Date(`${user.value.today}T00:00:00Z`)
  const weekday = (base.getUTCDay() + 6) % 7
  return [...'一二三四五六日'].map((label, index) => {
    const date = new Date(base)
    date.setUTCDate(date.getUTCDate() + index - weekday)
    return { label, date: date.toISOString().slice(0, 10), day: date.getUTCDate(), today: index === weekday }
  })
})
const studiedToday = computed(() => user.value?.checkins.includes(user.value.today))

function describeError(cause: unknown) {
  if (cause instanceof ApiError) {
    if (cause.code === 'username_exists') return '该账号已被使用，请选择其他账号。'
    if (cause.status === 429) return '尝试次数过多，请稍后重试。'
    if (cause.status === 401) return '请检查账号或密码，登录后重试。'
    if (cause.status === 400) return '请检查填写内容，再试一次。'
    if (cause.status === 404) return '找不到这项内容，请返回课程地图。'
  }
  return '连接失败，请检查网络后重试。'
}

async function perform(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await action() }
  catch (cause) { error.value = describeError(cause) }
  finally { busy.value = false }
}

async function loadProfile() {
  try {
    user.value = await api<User>('/api/me')
    progress.value = await api<Progress>('/api/progress')
    const preference = await api<{ autoPronounce: boolean }>('/api/study/preferences').catch(() => ({ autoPronounce: true }))
    autoPronounce.value = preference.autoPronounce
    await loadPracticeData()
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.status !== 401) throw cause
    user.value = null
    progress.value = { lessons: [], knowledgeByStage: {} }
  }
}

async function loadPracticeData() {
  if (!user.value) return
  const [mistakeData, weaknessData] = await Promise.all([
    api<{ items: StudyMistake[]; counts: typeof mistakeCounts.value }>('/api/study/mistakes?page=1&pageSize=20').catch(() => ({ items: [], counts: { pending: 0, consolidating: 0, mastered: 0 } })),
    api<{ questions: StudyQuestion[] }>(`/api/study/weakness?stageId=${encodeURIComponent(stageId.value)}`).catch(() => ({ questions: [] })),
  ])
  mistakes.value = mistakeData.items
  mistakeCounts.value = mistakeData.counts
  weaknessQuestions.value = weaknessData.questions
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const index = await api<{ grades: Grade[] }>('/api/courses')
    grades.value = index.grades
    const defaultStage = sections.value.find(item => item.id === 'hiragana') ?? sections.value[0]
    stageId.value = defaultStage?.id ?? 'hiragana'
    await refreshCourse()
  } catch (cause) {
    loadError.value = describeError(cause)
  } finally { loading.value = false }
}

async function refreshCourse() {
  const selected = stageId.value
  const latest = await api<Course>(`/api/courses/${encodeURIComponent(selected)}`)
  if (stageId.value === selected) {
    updatedCourse.value ||= !!course.value && course.value.version !== latest.version
    course.value = latest
  }
  return latest
}

async function selectStage(value: string) {
  await perform(async () => {
    if (value === stageId.value) return
    const next = await api<Course>(`/api/courses/${encodeURIComponent(value)}`)
    stageId.value = value
    course.value = next
    updatedCourse.value = false
    await loadPracticeData()
  })
}

function stepFromStudy(question: StudyQuestion): Step {
  if (question.kind === 'trace') return { kind: 'trace', key: question.key ?? question.target! }
  if (question.kind === 'word') return { kind: 'word', key: question.key ?? question.word! }
  if (question.kind === 'input') return { kind: 'input', key: question.key! }
  if (question.kind === 'pair') return { kind: 'pair', keys: question.keys ?? [] }
  return { kind: question.kind, target: question.target!, options: question.options ?? [], word: question.word, prompt: question.prompt }
}

function startPractice(source: 'weakness' | 'mistakes') {
  const questions = source === 'weakness' ? weaknessQuestions.value : mistakes.value.map(item => item.question)
  const steps = questions.map(stepFromStudy)
  if (!steps.length) return
  go('practice')
  runCourse.value = course.value
  studyScope.value = 'practice'
  studyRevision.value = 0
  lesson.value = undefined
  run.value = newAttempt(steps)
  result.value = false
}

function stopAudio() {
  voiceGeneration += 1
  audio?.pause()
  audio = undefined
  window.speechSynthesis?.cancel()
  audioNote.value = ''
}

function playCurrent() {
  const item = current.value
  if (!item || !autoPronounce.value) return
  if (item.kind === 'trace') speakKana(item.key)
  else if (item.kind === 'word' || item.kind === 'input') speakWord(item.key)
  else if (item.kind === 'beat' && item.word) speakWord(item.word)
  else if (item.kind === 'listen') speakKana(item.target)
}

async function speak(text: string, asset?: string) {
  stopAudio()
  const generation = voiceGeneration
  if (asset) {
    const player = new Audio(asset)
    audio = player
    try { await player.play(); return } catch { if (generation !== voiceGeneration) return }
  }
  const voice = window.speechSynthesis?.getVoices().find(item => item.lang.toLowerCase().startsWith('ja'))
  if (!voice) {
    audioNote.value = '暂无可用的日语音频，请参考读音提示。'
    return
  }
  const sound = new SpeechSynthesisUtterance(text)
  sound.lang = 'ja-JP'
  sound.rate = .82
  sound.voice = voice
  sound.onerror = event => {
    if (generation === voiceGeneration && !['canceled', 'interrupted'].includes(event.error)) audioNote.value = '音频播放失败，请参考读音提示。'
  }
  window.speechSynthesis.speak(sound)
}

function glyph(key: string) { return activeCourse.value?.kana[key]?.[0] ?? key }
function reading(key: string) { return activeCourse.value?.kana[key]?.[1] ?? key }
function speakKana(key: string) {
  const value = glyph(key)
  if (hasStandalonePronunciation(value)) void speak(value, activeCourse.value?.assets[`sound/${key}`])
}
function speakWord(key: string) {
  const word = activeCourse.value?.words[key]
  if (word) void speak(word.reading, activeCourse.value?.assets[`word/${key}`])
}
function lookupSound() {
  const card = lookup.value
  if (card && hasStandalonePronunciation(card.glyph)) void speak(card.glyph, card.sound)
}

async function showKana(glyph: string, reading: string) {
  const request = ++lookupRequest
  stopAudio()
  lookup.value = { request, glyph, reading }
  await nextTick()
  if (tab.value !== 'chart' || lookup.value?.request !== request) return
  lookupDialog.value?.showModal()
  const selected = katakana.value ? 'katakana' : 'hiragana'
  const data = selected === stageId.value ? course.value
    : sections.value.some(stage => stage.id === selected) ? await api<Course>(`/api/courses/${selected}`).catch(() => undefined)
      : undefined
  if (!lookupDialog.value?.open || lookup.value?.request !== request) return
  const key = Object.entries(data?.kana ?? {}).find(([, [value]]) => value === glyph)?.[0]
  if (key && data) lookup.value = { request, glyph, reading, sound: data.assets[`sound/${key}`], trace: data.assets[`trace/${key}`] }
  lookupSound()
}

function pathsFor(glyph?: string, asset?: string) {
  return (asset && remoteTrace.value[asset]) || (glyph && strokePaths[glyph]) || []
}

async function loadTrace(asset?: string) {
  if (!asset || remoteTrace.value[asset]) return
  try {
    const result = await api<{ paths: string[] }>(asset)
    if (Array.isArray(result.paths) && result.paths.every(path => typeof path === 'string')) remoteTrace.value[asset] = result.paths
  } catch { /* Keep the KanjiVG guide available if packaged media cannot load. */ }
}

watch(traceAsset, asset => { void loadTrace(asset) })
watch(lookupAsset, asset => { void loadTrace(asset) })

function showTab(page: Tab) {
  stopAudio()
  lookupDialog.value?.close()
  tab.value = page
  error.value = ''
  run.value = undefined
  lesson.value = undefined
  runCourse.value = undefined
  result.value = false
  traceScore.value = null
  tracePassed.value = false
  traceAttempts.value = 0
  window.scrollTo(0, 0)
}

function go(page: Tab) {
  if (busy.value) return
  showTab(page)
  if (router && router.currentRoute.value.path !== routes[page]) void router.push(routes[page])
}

watch(() => router?.currentRoute.value.path, path => {
  const page = tabFor(path)
  if (page !== tab.value) showTab(page)
})

function rowFor(id: string) { return progress.value.lessons.find(row => row.stageId === stageId.value && row.lessonId === id) }
function unlocked(item: Lesson) { return completed.value.includes(item.id) || !!rowFor(item.id)?.session || item.requires.every(id => completed.value.includes(id)) }

async function saveAttempt(item: Lesson, data: Course, attempt: Attempt, completed = false) {
  await api(`/api/progress/${encodeURIComponent(item.id)}`, 'PUT', {
    stageId: stageId.value, currentActivity: attempt.index, version: data.version, completed,
    independentCorrect: completed ? attempt.independent : undefined,
    assistedCorrect: completed ? attempt.assisted : undefined,
    session: completed ? null : attempt,
  })
  const prior = rowFor(item.id)
  progress.value.lessons = [
    ...progress.value.lessons.filter(row => row !== prior),
    { lessonId: item.id, stageId: stageId.value, currentActivity: attempt.index, version: data.version, completed: completed || !!prior?.completed,
      independentCorrect: Math.max(prior?.independentCorrect ?? 0, completed ? attempt.independent : 0),
      assistedCorrect: Math.max(prior?.assistedCorrect ?? 0, completed ? attempt.assisted : 0), session: completed ? null : attempt },
  ]
}

function supplementCount(item: Lesson) {
  return course.value && completed.value.includes(item.id) ? supplementSteps(course.value, item, known.value).length : 0
}

async function start(id: string, supplement = false) {
  const data = course.value
  const item = data?.lessons.find(item => item.id === id)
  if (!data || !item || !unlocked(item)) return
  if (!user.value) {
    go('profile')
    launchAfterLogin.value = id
    return
  }
  await perform(async () => {
    const previous = rowFor(id)
    const latest = await refreshCourse()
    const version = previous?.session ? previous.version : latest.version
    const snapshot = version === latest.version ? latest : await api<Course>(`/api/courses/${encodeURIComponent(stageId.value)}?version=${version}`)
    const active = snapshot.lessons.find(item => item.id === id)
    if (!active) throw new ApiError(404, 'lesson_not_found')
    const steps = supplement ? supplementSteps(snapshot, active, known.value) : buildSteps(snapshot, active, known.value)
    if (!steps.length && !previous?.session) return
    const attempt = previous?.session ?? newAttempt(steps, supplement)
    if (!previous?.session) await saveAttempt(active, snapshot, attempt)
    lesson.value = active
    runCourse.value = snapshot
    run.value = attempt
    studyScope.value = `lesson:${stageId.value}:${active.id}`
    studyRevision.value = 0
    traceScore.value = null
    tracePassed.value = false
    traceAttempts.value = 0
    result.value = false
    stopAudio()
    window.scrollTo(0, 0)
  })
}

async function persistStudy(attempt: Attempt, steps: Step[], outcome: 'correct' | 'incorrect' | 'hint_correct' | 'hint_incorrect' | 'skipped', step: Step, finished: boolean) {
  if (!user.value || !runCourse.value || !studyScope.value) return
  const questions = studyQuestions(steps, stageId.value, lesson.value?.id ?? 'h01', runCourse.value.version)
  const question = questions[Math.max(0, Math.min(attempt.index - 1, questions.length - 1))]
  if (!question) return
  const mutation = {
    scope: studyScope.value, revision: studyRevision.value, mutationId: `${attempt.id}:${attempt.index}:${outcome}`, complete: finished,
    session: { id: attempt.id, source: studyScope.value === 'practice' ? 'weakness' : 'lesson', queue: questions, finished,
      stats: { firstCorrect: attempt.independent, firstWrong: attempt.missed.length, hints: attempt.hint ? 1 : 0, retryCorrect: 0,
        revealed: 0, skipped: outcome === 'skipped' ? 1 : 0, assessed: attempt.independent + attempt.assisted, pending: attempt.missed.length } },
    event: { question, outcome, round: 0, instanceId: `${attempt.id}:${attempt.index}` },
  }
  try {
    const result = await api<{ revision: number }>('/api/study/session', 'PUT', mutation)
    studyRevision.value = result.revision
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.status !== 409) throw cause
    const current = await api<{ revision: number }>(`/api/study/session?scope=${encodeURIComponent(studyScope.value)}`)
    studyRevision.value = current.revision
  }
}

function drill(mode: Drill) {
  const knownKeys = mode === 'trace' ? knownCards.value : standaloneCards.value
  const steps: Step[] = []
  if (mode === 'trace') steps.push(...knownKeys.map(key => ({ kind: 'trace' as const, key })))
  if (mode === 'listen') for (const key of knownKeys) {
    const others = knownKeys.filter(item => item !== key).slice(0, 3)
    if (others.length) steps.push({ kind: 'listen', target: key, options: [...others.slice(0, 1), key, ...others.slice(1)] })
  }
  if (mode === 'pair') for (let start = 0; start < knownKeys.length; start += 5) {
    const group = knownKeys.slice(start, start + 5)
    if (group.length > 1) steps.push({ kind: 'pair', keys: group })
  }
  if (!steps.length) return
  runCourse.value = course.value
  run.value = newAttempt(steps)
}

async function submitAuth() {
  await perform(async () => {
    await api(`/api/auth/${registering.value ? 'register' : 'login'}`, 'POST', {
      username: username.value, password: password.value, ...(registering.value ? { nickname: nickname.value } : {}),
    })
    password.value = ''
    await loadProfile()
  })
  if (user.value && launchAfterLogin.value) {
    const id = launchAfterLogin.value
    launchAfterLogin.value = undefined
    go('home')
    await start(id)
  }
}

async function logout() {
  await perform(async () => {
    await api('/api/auth/logout', 'POST')
    user.value = null
    progress.value = { lessons: [], knowledgeByStage: {} }
  })
}

function copyRun(attempt: Attempt): Attempt { return JSON.parse(JSON.stringify(attempt)) }

async function updateRun(update: (value: Attempt) => void) {
  if (!run.value) return
  const next = copyRun(run.value)
  update(next)
  await perform(async () => {
    if (lesson.value && runCourse.value) await saveAttempt(lesson.value, runCourse.value, next)
    run.value = next
  })
}

function choose(choice: string) {
  const question = quiz.value
  if (!question || run.value?.selected !== null) return
  void updateRun(next => { next.selected = choice; next.hint ||= !isCorrectChoice(choice, question.target) }).then(() => {
    if (run.value?.selected === null || !quiz.value) return
    if (quiz.value.word) speakWord(quiz.value.word)
    else speakKana(quiz.value.target)
  })
}

async function checkTrace() {
  if (!traceBoard.value || !run.value || !current.value || current.value.kind !== 'trace') return
  const score = traceBoard.value.check()
  traceScore.value = score
  traceAttempts.value++
  tracePassed.value = score >= HANDWRITING_PASS
  if (!tracePassed.value && traceAttempts.value >= 2) {
    tracePassed.value = true
    traceScore.value = score
  }
}

async function match(key: string) {
  if (!run.value || !pairChoice.value || run.value.matched.includes(key)) return
  const selected = pairChoice.value
  if (selected !== key) {
    pairNote.value = `${glyph(selected)} 读 ${reading(selected)}`
    await updateRun(next => { next.hint = true })
    return
  }
  pairNote.value = ''
  await updateRun(next => { next.matched.push(key) })
  pairChoice.value = ''
}

function typeKey(key: string) {
  if (!run.value || run.value.typed === expected.value) return
  const next = run.value.typed + key
  if (expected.value.startsWith(next)) {
    run.value.typed = next
    typingNote.value = ''
  } else typingNote.value = '再试一个按键。'
}

async function advance(skip = false) {
  if (!run.value || !current.value || (!skip && !canContinue.value)) return
  const next = copyRun(run.value)
  const step = current.value
  const choiceCorrect = !isQuiz(step) || isCorrectChoice(next.selected, step.target)
  const assisted = next.hint || skip || !choiceCorrect
  const traceCorrect = step.kind !== 'trace' || (traceScore.value ?? 0) >= HANDWRITING_PASS
  const correct = !skip && choiceCorrect && traceCorrect
  if (step.kind === 'trace' && !traceCorrect && traceAttempts.value >= 2 && !next.steps.slice(next.index + 1).some(item => item.kind === 'trace' && item.key === step.key)) {
    next.steps.push(step)
    next.missed.push(step.key)
  }
  if (isQuiz(step) && assisted) {
    if (!next.missed.includes(step.target)) next.missed.push(step.target)
    if (!step.retry) next.steps.push({ ...step, options: [...step.options.slice(1), step.options[0]], retry: true })
  }
  if (!skip && step.kind !== 'trace' && step.kind !== 'word' && !(isQuiz(step) && step.retry)) {
    if (assisted) next.assisted += 1
    else if (correct) next.independent += 1
  }
  next.index += 1
  const finished = next.index >= next.steps.length
  await perform(async () => {
    const outcome = skip ? 'skipped' : correct ? (assisted ? 'hint_correct' : 'correct') : (assisted ? 'hint_incorrect' : 'incorrect')
    await persistStudy(next, next.steps, outcome, step, finished)
    const knowledgeIds = isQuiz(step) ? [step.target] : step.kind === 'pair' ? step.keys : step.kind === 'trace' ? [step.key] : [`word/${step.key}`]
    if (lesson.value && runCourse.value) {
      await api('/api/events', 'POST', { stageId: stageId.value, lessonId: lesson.value.id, version: runCourse.value.version,
        activityType: step.kind, correct, usedHint: assisted || step.kind === 'trace', knowledgeIds,
        eventId: `${next.id}-${next.index}` })
    } else if (user.value && runCourse.value) {
      const source = runCourse.value.lessons.find(item => lessonCards(item).some(key => knowledgeIds.includes(key)))
      if (source) await api('/api/events', 'POST', { stageId: stageId.value, lessonId: source.id, version: runCourse.value.version,
        activityType: `practice-${step.kind}`, correct, usedHint: assisted || step.kind === 'trace', knowledgeIds,
        eventId: `${next.id}-${next.index}` })
    }
    Object.assign(next, { selected: null, hint: false, written: false, typed: '', matched: [] })
    if (lesson.value && runCourse.value) await saveAttempt(lesson.value, runCourse.value, next, finished)
    if (lesson.value && correct && (step.kind === 'trace' || step.kind === 'word')) {
      progress.value.knowledgeByStage[stageId.value] = [...new Set([...known.value, ...knowledgeIds])]
    }
    run.value = next
    result.value = finished
    if (user.value && (finished || !studiedToday.value)) {
      void api<User>('/api/me').then(value => { user.value = value }).catch(() => undefined)
    }
    if (finished && lesson.value) void refreshCourse().catch(() => undefined)
    window.scrollTo(0, 0)
  })
}

const road = computed(() => {
  const count = course.value?.lessons.length ?? 0
  const paths = ['M112 62']
  for (let index = 1; index < count; index++) {
    const previous = (index - 1) * 124 + 62
    const x = index % 2 ? 207 : 112
    const start = index % 2 ? 112 : 207
    paths.push(`C${start} ${previous + 62} ${x} ${previous + 62} ${x} ${previous + 124}`)
  }
  return { d: paths.join(' '), viewBox: `0 0 500 ${Math.max(count, 1) * 124}` }
})

watch(() => run.value?.index, () => {
  stopAudio()
  pairChoice.value = ''
  pairNote.value = ''
  typingNote.value = ''
  traceScore.value = null
  tracePassed.value = false
  traceAttempts.value = 0
  nextTick(playCurrent)
})

onMounted(() => {
  void load()
  void loadProfile().catch(cause => { error.value = describeError(cause) })
})
</script>

<template>
  <div class="learn-app">
    <LearnArt/>
    <header><div class="wrap">
      <button class="brand" type="button" aria-label="日和首页" @click="go('home')"><svg aria-hidden="true"><use href="#dog"/></svg>日和</button>
      <nav aria-label="主导航">
        <button v-for="entry in tabs" :key="entry.page" :class="{ active: tab === entry.page }" :aria-current="tab === entry.page ? 'page' : undefined" type="button" @click="go(entry.page)"><Icon :name="entry.icon"/>{{ entry.label }}</button>
      </nav>
      <div id="days"><Icon name="fire"/>{{ user?.streak ?? 0 }} 天</div>
    </div></header>

    <main class="wrap">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <section v-if="run" class="lesson">
        <template v-if="result">
          <div class="card">
            <svg width="140" height="140" aria-hidden="true"><use href="#dog"/></svg>
            <h1>{{ run.supplement ? '补充学习完成' : lesson ? `${lesson.title} · 已通关` : '专项练习完成' }}</h1>
            <p class="muted">独立答对 {{ run.independent }} 题 · 辅助完成 {{ run.assisted }} 题</p>
            <p v-if="run.missed.length" class="notice">下次再看看 {{ run.missed.map(glyph).join('、') }}</p>
            <div class="action"><button class="primary" type="button" @click="go(lesson ? 'home' : tab)">{{ lesson ? '返回地图' : '返回练习' }}</button></div>
          </div>
        </template>
        <template v-else-if="current">
          <div class="line lesson-progress"><button type="button" :disabled="busy" @click="go(lesson ? 'home' : tab)"><Icon name="close"/> 退出</button><progress :max="run.steps.length" :value="run.index" aria-label="课程进度"/><small>{{ run.index + 1 }} / {{ run.steps.length }}</small></div>
          <div class="card">
            <template v-if="current.kind === 'trace' && card">
              <h1>{{ current.supplement ? '先认识这个假名' : '跟着描一描' }}</h1>
              <p class="muted">{{ traceGuide.length }} 画　<button v-if="hasStandalonePronunciation(card[0])" type="button" lang="ja" @click="speakKana(current.key)"><Icon name="sound"/> {{ card[0] }} · {{ card[1] }}</button><span v-else><span lang="ja">{{ card[0] }}</span> · 放在词中练读</span></p>
              <StrokeBoard ref="traceBoard" :key="current.key" :paths="traceGuide" @ink="value => { if (run) run.written = value }"/>
              <p v-if="traceScore !== null" class="notice" role="status">{{ traceScore }} 分 · {{ handwritingGrade(traceScore) }}{{ traceScore < HANDWRITING_PASS ? '，请再描一次' : '' }}</p>
            </template>
            <template v-else-if="current.kind === 'word' && currentWord">
              <h1>读一读这个词</h1>
              <img v-if="wordImage" :src="wordImage" class="word-art" alt="">
              <div class="big" lang="ja">{{ currentWord.display }}</div>
              <p class="muted">{{ currentWord.zh }}</p>
              <button class="soft" type="button" @click="speakWord(current.key)"><Icon name="sound"/> 播放整词</button>
            </template>
            <template v-else-if="current.kind === 'input' && currentWord">
              <h1>试着拼出这个词</h1>
              <button class="big" type="button" lang="ja" @click="speakWord(current.key)">{{ currentWord.display }}</button>
              <p class="muted">{{ currentWord.zh }}</p>
              <label class="roman-input">输入罗马字<input v-model.trim="run.typed" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="text" :maxlength="expected.length" @input="run.typed = run.typed.toLowerCase()" @keydown.enter.prevent="advance()"></label>
              <div class="center key-row"><button v-for="key in keys" :key="key" class="option" type="button" @click="typeKey(key)">{{ key }}</button></div>
              <p v-if="typingNote" class="notice" role="status">{{ typingNote }}</p>
              <button class="soft" type="button" :disabled="busy || run.hint" @click="updateRun(next => { next.hint = true })">查看拼写提示</button>
              <p v-if="run.hint" class="notice">{{ expected.toUpperCase().split('').join(' · ') }}</p>
            </template>
            <template v-else-if="current.kind === 'pair'">
              <h1>把假名和读音配成对</h1>
              <p class="muted">先选假名，再点对应的读音。</p>
              <div class="center"><button v-for="key in current.keys" :key="key" class="option" :class="{ right: pairChoice === key || run.matched.includes(key) }" type="button" lang="ja" :disabled="busy || run.matched.includes(key)" @click="pairChoice = key; speakKana(key)">{{ glyph(key) }}</button></div>
              <div class="center"><button v-for="key in [...current.keys].reverse()" :key="key" class="option" :class="{ right: run.matched.includes(key) }" :disabled="busy || !pairChoice || run.matched.includes(key)" type="button" @click="match(key)">{{ reading(key) }}</button></div>
              <p class="notice" role="status">{{ pairNote || (canContinue ? '全部配对成功' : `还剩 ${current.keys.length - run.matched.length} 对`) }}</p>
            </template>
            <template v-else-if="quiz">
              <h1>{{ quiz.kind === 'listen' ? '听音选字' : quiz.kind === 'read' ? '看字选读音' : quiz.prompt }}</h1>
              <button v-if="quiz.kind === 'listen'" class="soft listen" type="button" @click="speakKana(quiz.target)"><Icon name="sound"/> 播放读音</button>
              <div v-else-if="quiz.kind === 'read'" class="big" lang="ja">{{ glyph(quiz.target) }}</div>
              <button v-else-if="quiz.word && currentWord" class="big" type="button" lang="ja" @click="speakWord(quiz.word)">{{ currentWord.display }}</button>
              <div class="center"><button v-for="choice in quiz.options" :key="choice" class="option" :class="{ right: run.selected !== null && choice === quiz.target, wrong: run.selected === choice && choice !== quiz.target }" :disabled="busy || run.selected !== null" type="button" :lang="quiz.kind === 'read' ? undefined : 'ja'" @click="choose(choice)">{{ quiz.kind === 'read' ? reading(choice) : glyph(choice) }}</button></div>
              <p v-if="run.selected !== null" class="notice" role="status">{{ run.selected === quiz.target ? '答对了！' : quiz.retry ? '跟着读一遍就可以继续。' : '一起读一遍，稍后再试。' }}　<span lang="ja">{{ glyph(quiz.target) }}</span><template v-if="quiz.kind !== 'beat'"> · {{ reading(quiz.target) }}</template></p>
              <button v-else class="hint" type="button" :disabled="busy" @click="choose('')">看提示</button>
            </template>
            <p v-if="audioNote" class="muted" role="status">{{ audioNote }}</p>
            <div class="action">
              <small v-if="current.kind === 'trace'">可以一直看着范字</small>
              <button v-if="current.kind === 'trace' && run.written" class="soft" type="button" :disabled="busy" @click="checkTrace">检查书写</button>
              <button v-if="current.kind === 'input' || current.kind === 'pair'" class="hint" type="button" :disabled="busy" @click="advance(true)">稍后再练</button>
              <button class="primary" type="button" :disabled="busy || !canContinue" @click="advance()">{{ run.index + 1 === run.steps.length ? '完成' : '继续' }}</button>
            </div>
          </div>
        </template>
      </section>

      <section v-else-if="tab === 'home'" class="home">
        <div class="hero"><svg viewBox="0 0 420 200" aria-hidden="true"><use href="#land"/></svg><section><span class="pill">{{ stage?.grade ?? '一年级' }}</span><h1>{{ stageName }}入门</h1><p>听一听，描一描，读出第一个词。</p></section></div>
        <div v-if="sections.length > 1" class="stage-picker"><label>学习阶段 <select :value="stageId" :disabled="busy" @change="selectStage(($event.target as HTMLSelectElement).value)"><option v-for="entry in sections" :key="entry.id" :value="entry.id">{{ entry.grade }} · {{ entry.name }}</option></select></label></div>
        <p v-if="updatedCourse" class="status muted" role="status">课程已更新，学习记录已保留。</p>
        <p v-if="loading" class="status">正在加载课程…</p>
        <div v-else-if="loadError" class="status"><p role="alert">{{ loadError }}</p><button class="soft" type="button" @click="load">重新加载</button></div>
        <div v-else-if="course?.lessons.length" class="path" :aria-busy="busy">
          <svg class="road" :viewBox="road.viewBox" preserveAspectRatio="none" aria-hidden="true"><path :d="road.d" fill="none" stroke="#d4e4dc" stroke-dasharray="6 14" stroke-linecap="round" stroke-width="8"/></svg>
          <div v-for="(item, index) in course.lessons" :key="item.id" class="stop">
            <button class="node" :class="{ done: completed.includes(item.id), current: !completed.includes(item.id) && unlocked(item) }" :disabled="busy || !unlocked(item)" :aria-label="`第 ${index + 1} 关 ${item.title}`" type="button" @click="start(item.id)">{{ completed.includes(item.id) ? '✓' : lessonCards(item).map(glyph)[0] ?? index + 1 }}</button>
            <div><small>第 {{ index + 1 }} 关　<span lang="ja">{{ lessonCards(item).map(glyph).join('') }}</span></small><h3>{{ item.title }}</h3>
              <button v-if="unlocked(item)" class="primary" :disabled="busy" type="button" @click="start(item.id)">{{ rowFor(item.id)?.session ? '继续学习' : completed.includes(item.id) ? '再练一次' : '开始学习' }} <Icon name="arrow"/></button>
              <small v-else><Icon name="lock"/> 完成前置关卡解锁</small>
              <button v-if="!rowFor(item.id)?.session && supplementCount(item)" class="supplement" type="button" :disabled="busy" @click="start(item.id, true)">补充学习 · {{ supplementCount(item) }} 项</button>
            </div>
          </div>
        </div>
        <p v-else class="status">这个阶段还没有可学习的课程。</p>
      </section>

      <section v-else-if="tab === 'chart'" class="lesson">
        <div class="line between chart-heading"><h1>五十音图</h1><div class="center"><button :class="katakana ? 'soft' : 'primary'" type="button" :aria-pressed="!katakana" @click="katakana = false">平假名</button><button :class="katakana ? 'primary' : 'soft'" type="button" :aria-pressed="katakana" @click="katakana = true">片假名</button></div></div>
        <p class="muted">点字听读音，跟着笔顺描写。</p>
        <div class="grid"><template v-for="(item, index) in chart" :key="index"><span v-if="item.glyph === ' '" aria-hidden="true"></span><button v-else class="option" type="button" @click="showKana(katakana ? String.fromCharCode(item.glyph.charCodeAt(0) + 96) : item.glyph, item.reading)"><span lang="ja">{{ katakana ? String.fromCharCode(item.glyph.charCodeAt(0) + 96) : item.glyph }}</span><small>{{ item.reading }}</small></button></template></div>
      </section>

      <section v-else-if="tab === 'practice'" class="mobilePage">
        <h1>练习</h1><p class="muted">根据实际答题表现安排复习。</p>
        <div class="card practice-focus">
          <h2>弱点强化</h2><p class="muted">优先练习错误多、提示多或较久未复习的能力。</p>
          <button class="primary" type="button" :disabled="!weaknessQuestions.length" @click="startPractice('weakness')">开始强化 <small v-if="weaknessQuestions.length">{{ weaknessQuestions.length }} 题 · 约 5 分钟</small></button>
          <p v-if="!weaknessQuestions.length" class="muted">完成几道主线题后，这里会生成针对性练习。</p>
        </div>
        <div class="card practice-focus">
          <div class="line between"><div><h2>错题库</h2><p class="muted">待复习 {{ mistakeCounts.pending + mistakeCounts.consolidating }} 题 · 已掌握 {{ mistakeCounts.mastered }} 题</p></div><strong>{{ mistakes.length }} 题</strong></div>
          <button class="soft" type="button" :disabled="!mistakes.length" @click="startPractice('mistakes')">查看错题并重练</button>
          <p v-if="!mistakes.length" class="muted">还没有错题。主线学习中遇到错误、提示或跳过后会自动记录。</p>
        </div>
      </section>

      <section v-else class="mobilePage">
        <div v-if="user" class="card account">
          <div class="line"><svg width="72" height="72" aria-hidden="true"><use href="#dog"/></svg><div><h2>{{ user.nickname }}</h2><small>@{{ user.username }}</small></div></div>
          <div class="line between"><b>{{ stage?.grade ?? '一年级' }} · {{ stageName }}</b><small>已通关 {{ completed.length }} 关</small><button class="soft" type="button" :disabled="busy" @click="logout">退出登录</button></div>
        </div>
        <div v-else class="card account">
          <h1>{{ registering ? '注册账号' : '登录日和' }}</h1>
          <p class="muted">登录后可保存课程进度和打卡记录。</p>
          <form class="auth-form" @submit.prevent="submitAuth">
            <label>账号<input v-model.trim="username" required minlength="3" maxlength="32" pattern="[a-zA-Z0-9_.\-]+" autocapitalize="none" autocomplete="username"></label>
            <label v-if="registering">昵称<input v-model.trim="nickname" required maxlength="32" autocomplete="nickname"></label>
            <label>密码<input v-model="password" type="password" required :minlength="registering ? 8 : undefined" maxlength="128" :autocomplete="registering ? 'new-password' : 'current-password'"></label>
            <div class="line"><button class="primary" type="submit" :disabled="busy">{{ registering ? '注册' : '登录' }}</button><button class="soft" type="button" :disabled="busy" @click="registering = !registering; error = ''">{{ registering ? '已有账号' : '注册账号' }}</button></div>
          </form>
        </div>
        <div v-if="user" class="card"><div class="line between"><h3>本周打卡</h3><small>{{ Number(user.today.slice(5, 7)) }} 月</small></div><div class="week"><div v-for="day in dates" :key="day.label">{{ day.label }}<b :class="{ today: day.today, yes: user.checkins.includes(day.date) }">{{ user.checkins.includes(day.date) ? '✓' : day.day }}</b></div></div><p class="muted">{{ studiedToday ? '今天已打卡，明天见！' : '完成一次学习，点亮今天的日历。' }}</p><button class="soft" type="button" @click="autoPronounce = !autoPronounce; api('/api/study/preferences', 'PATCH', { autoPronounce }).catch(() => undefined)">{{ autoPronounce ? '关闭非听力题自动发音' : '开启非听力题自动发音' }}</button></div>
      </section>
    </main>

    <dialog ref="lookupDialog" :aria-label="lookup?.glyph" @close="stopAudio">
      <div v-if="lookup">
        <h1 class="big" lang="ja">{{ lookup.glyph }}</h1>
        <h2>{{ hasStandalonePronunciation(lookup.glyph) ? lookup.reading : '放在词中练读' }}</h2>
        <p v-if="audioNote" class="muted" role="status">{{ audioNote }}</p>
        <StrokeBoard :key="lookup.glyph" :paths="lookupGuide"/>
        <div class="action">
          <button class="soft" type="button" @click="lookupDialog?.close()">关闭</button>
          <button v-if="hasStandalonePronunciation(lookup.glyph)" class="primary" type="button" @click="lookupSound"><Icon name="sound"/> 重听</button>
        </div>
      </div>
    </dialog>
  </div>
</template>
