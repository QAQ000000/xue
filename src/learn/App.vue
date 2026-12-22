<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { routerKey } from 'vue-router'
import Icon from './Icon.vue'
import LearnArt from './LearnArt.vue'
import StrokeBoard from './StrokeBoard.vue'
import { api, ApiError, type Grade, type Progress, type User } from './api'
import type { Course, Lesson } from '../shared/course'
import { buildSteps, chart, isQuiz, lessonCards, strokePaths, supplementSteps, type Step } from './model'
import { gradeChoice, gradeTrace, judgeInput, type GradingResult } from '../shared/judging'
import { hasStandalonePronunciation } from '../shared/pronunciation'
import { handwritingGrade } from '../shared/handwriting'
import { isCorrectOutcome, type StudyEvent, type StudyOutcome, type StudyQuestion, type StudySource } from '../shared/study'
import { pairOptions } from '../shared/pairing'
import { expectedAnswer, readingInputTokens, restoreLegacy, studyQuestions } from './study-questions'
import { abandonPairs, isLastQuestion as lastQuestion, mutationToken, newRun, nextQuestion, progress as runProgress, recordOutcome, recordPair,
  restoreStudyRun, shuffleQuestion, type SavedStudyRun, type StudyRun } from './study-run'
import { adaptReappearance, addLessonWarmup } from './lesson-queue'
import PracticePage from './PracticePage.vue'
import { usePronunciation } from './use-pronunciation'
import { useStudySounds } from './use-study-sounds'
import SoundSettings from './SoundSettings.vue'
import AboutPage from './AboutPage.vue'
import StudyResult from './StudyResult.vue'
import { useStudyTime } from './use-study-time'
import { useInputDraft } from './use-input-draft'

const routes = {
  home: '/', chart: '/chart', practice: '/practice', profile: '/profile', settings: '/settings',
  about: '/settings/about', licenses: '/settings/about/licenses',
} as const
type Tab = keyof typeof routes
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
const tab = ref<Tab>(tabFor(router?.currentRoute.value.path))
const activeTab = computed(() => routes[tab.value].startsWith(routes.settings) ? 'profile' : tab.value)
const user = ref<User | null>(null)
const progress = ref<Progress>({ lessons: [], knowledgeByStage: {} })
const grades = ref<Grade[]>([])
const stageId = ref('hiragana')
const course = ref<Course>()
const updatedCourse = ref(false)
const courseVersions = ref<Record<string, Course>>({})
const lesson = ref<Lesson>()
const run = ref<StudyRun>()
const result = computed(() => run.value?.finished)
const celebrationId = ref<string>()
const stageCompleted = ref(false)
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
const sounds = useStudySounds()
const soundSettings = sounds.settings
const { audioNote, speak, stopAudio } = usePronunciation(manual => {
  if (manual) sounds.cancelSpeech()
}, sounds.setSpeechActive)
const traceBoard = ref<InstanceType<typeof StrokeBoard>>()
const written = ref(false)
const composingInput = ref(false)
const romanInput = ref<HTMLInputElement>()
const continueButton = ref<HTMLButtonElement>()
const inputValue = computed({ get: () => run.value?.typed ?? '', set: updateInput })
const inputDraft = useInputDraft()
const wrongPair = ref<{ glyph: string; option: string }>()
let pairReset: number | undefined
const guestPronunciationKey = 'hiyori:auto-pronounce'
function guestPronunciation() {
  try { return localStorage.getItem(guestPronunciationKey) !== 'off' } catch { return true }
}
const autoPronounce = ref(guestPronunciation())
const pending = ref<Record<string, number>>({})
const activeLessons = ref<string[]>([])
const resumePractice = ref(false)
const weaknessQuestions = ref<StudyQuestion[]>([])
const studyRevision = ref(0)
const studyScope = ref('')
const studyTime = useStudyTime(() => run.value && !run.value.finished
  ? { scope: studyScope.value, id: run.value.id, activeMs: run.value.activeMs } : undefined)
const remoteTrace = ref<Record<string, string[]>>({})
let lookupRequest = 0

const sections = computed(() => grades.value.flatMap(grade => grade.stages.map(stage => ({ ...stage, grade: grade.name }))))
const stage = computed(() => sections.value.find(item => item.id === stageId.value))
const stageName = computed(() => stage.value?.name ?? '平假名')
const completed = computed(() => progress.value.lessons.filter(row => row.stageId === stageId.value && row.completed).map(row => row.lessonId))
const known = computed(() => progress.value.knowledgeByStage[stageId.value] ?? [])
const question = computed(() => run.value && !run.value.finished ? run.value.queue[run.value.cursor] : undefined)
const activeCourse = computed(() => question.value ? courseVersions.value[versionKey(question.value)] : course.value)
const current = computed(() => question.value && stepFromStudy(question.value))
const remainingPairAnswers = computed(() => current.value?.kind === 'pair'
  ? current.value.keys.filter(key => !run.value?.matched.includes(key)).map(key => glyph(key) + ' · ' + reading(key)).join('，')
  : '')
const feedback = computed(() => run.value?.feedback)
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
const currentSentence = computed(() => {
  if (question.value?.kind !== 'sentence') return
  return activeCourse.value?.lessons.find(item => item.id === question.value?.lessonId)?.activities
    .find(item => item.type === 'sentence' && item.id === question.value?.key)
})
const teaching = computed(() => current.value?.kind === 'word' || current.value?.kind === 'sentence')
const expected = computed(() => question.value && activeCourse.value ? expectedAnswer(question.value, activeCourse.value) ?? '' : '')
const promptKeys = 'abcdefghijklmnopqrstuvwxyz'.split('')
const nextLesson = computed(() => lesson.value && course.value?.lessons.find(item =>
  item.id !== lesson.value?.id && !completed.value.includes(item.id) && item.requires.every(id => id === lesson.value?.id || completed.value.includes(id))))
const resultPendingLabels = computed(() => [...new Set(run.value?.pendingQuestions?.flatMap(item => {
  const data = courseVersions.value[versionKey(item)]
  return item.knowledgeIds.flatMap(id => {
    const label = id.startsWith('word/') ? data?.words[id.slice(5)]?.display : data?.kana[id]?.[0]
    return label ? [label] : []
  })
}) ?? [])])
const isLastQuestion = computed(() => run.value && lastQuestion(run.value))
const lessonProgress = computed(() => run.value ? runProgress(run.value) : { value: 0, max: 1 })
const excludedChoice = computed(() => run.value?.hint && quiz.value && quiz.value.options.length > 2
  ? quiz.value.options.find(choice => choice !== quiz.value?.target) : undefined)
const hintText = computed(() => {
  if (current.value?.kind === 'input') return '提示开头按键 ' + expected.value.charAt(0)
  if (current.value?.kind === 'pair') return '先配对 ' + glyph(current.value.keys[0]) + ' · ' + reading(current.value.keys[0])
  if (current.value?.kind === 'beat') return '把整词听一遍，按题目位置数一数。'
  return '提示：留意读音开头 ' + reading(quiz.value?.target ?? '').charAt(0)
})
const feedbackLabel = computed(() => {
  const entry = feedback.value
  if (!entry) return ''
  if (entry.score !== undefined) return entry.score + ' 分 · ' + handwritingGrade(entry.score)
  if (entry.question.kind === 'pair' && entry.outcome === 'correct') return '配对完成'
  return { correct: '答对了！', acceptable: '答对了！', incorrect: '答错了', hint_correct: '借助提示答对', hint_incorrect: '借助提示后仍答错',
    revealed: '已查看答案', skipped: '已跳过', introduced: '', hint: '', trace_failed: '未通过', retry_available: '' }[entry.outcome]
})
const answerLabel = computed(() => {
  const answer = feedback.value?.answer ?? ''
  if (current.value?.kind === 'pair' && answer.includes('→')) {
    const [card, option] = answer.split('→')
    return glyph(card) + ' → ' + reading(option)
  }
  if (quiz.value) return quiz.value.kind === 'read' ? reading(answer) : glyph(answer)
  return answer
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
    if (cause.status === 409) return '此会话已在另一处更新，已加载最新进度。'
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
    await reloadStudyOverview()
    if (tab.value === 'practice') await loadPracticeData()
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.status !== 401) throw cause
    user.value = null
    progress.value = { lessons: [], knowledgeByStage: {} }
  }
}

async function reloadStudyOverview() {
  if (!user.value) return
  const data = await api<{ lessons: Record<string, number>; activeLessons: string[]; resumePractice: boolean }>('/api/study/pending')
  pending.value = data.lessons
  activeLessons.value = data.activeLessons
  resumePractice.value = data.resumePractice
}

async function loadPracticeData() {
  const userId = user.value?.id
  if (!userId) return
  const response = await api<{ questions: StudyQuestion[] }>('/api/study/weakness')
  if (user.value?.id === userId) weaknessQuestions.value = response.questions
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
  if (question.kind === 'trace') return { kind: 'trace', key: question.key ?? question.target!, supplement: question.supplement }
  if (question.kind === 'word') return { kind: 'word', key: question.key ?? question.word! }
  if (question.kind === 'input' || question.kind === 'sentence') return { kind: question.kind, key: question.key! }
  if (question.kind === 'pair') return { kind: 'pair', keys: question.keys ?? [] }
  return { kind: question.kind, target: question.target!, options: question.options ?? [], word: question.word, prompt: question.prompt }
}

type SavedStudy = { revision: number; session: SavedStudyRun | null }
const studyUrl = '/api/study/session'

function versionKey(item: StudyQuestion) { return item.stageId + '/' + item.version }

async function prepareCourses(questions: StudyQuestion[]) {
  const versions = new Map(questions.map(item => [versionKey(item), item]))
  await Promise.all([...versions].map(async ([key, item]) => {
    if (!courseVersions.value[key]) {
      courseVersions.value[key] = await api<Course>('/api/courses/' + item.stageId + '?version=' + item.version)
    }
  }))
}

function readStudy(scope: string) {
  return api<SavedStudy>(studyUrl + '?scope=' + encodeURIComponent(scope))
}

async function persist(next: StudyRun, event?: StudyEvent | StudyEvent[], restart = false, celebrate = false) {
  const scope = studyScope.value
  next.activeMs = studyTime.read(next.id) ?? next.activeMs
  const payload = {
    scope, revision: studyRevision.value, mutationId: mutationToken(),
    session: next, ...(Array.isArray(event) ? { pairEvents: event } : { event }), complete: next.finished, restart,
  }
  let saved: SavedStudy
  try {
    saved = await api<SavedStudy>(studyUrl, 'PUT', payload)
  } catch (cause) {
    if (!(cause instanceof ApiError)) {
      saved = await api<SavedStudy>(studyUrl, 'PUT', payload)
    } else if (cause.status === 409) {
      saved = await readStudy(scope)
      if (saved.session) await prepareCourses([...saved.session.queue, ...saved.session.pendingQuestions ?? []])
      studyRevision.value = saved.revision
      const restored = saved.session && restoreStudyRun(saved.session)
      run.value = restored && (!restored.finished || saved.session?.finished) ? restored : undefined
      throw cause
    } else throw cause
  }
  studyRevision.value = saved.revision
  if (saved.session) studyTime.synced(saved.session.id, saved.session.activeMs)
  if (saved.session?.finished) {
    const currentLesson = lesson.value
    stageCompleted.value = !!currentLesson && !next.supplement && !completed.value.includes(currentLesson.id) &&
      !!course.value?.lessons.length && course.value.lessons.every(item => item.id === currentLesson.id || completed.value.includes(item.id))
  }
  if (saved.session?.id === next.id && saved.session.finished && celebrate) celebrationId.value = next.id
  run.value = saved.session ? restoreStudyRun(saved.session) : undefined
}

async function startPractice(source: Exclude<StudySource, 'lesson'>, questions?: StudyQuestion[]) {
  await perform(async () => {
    const saved = await readStudy('practice')
    const resume = saved.session && !saved.session.finished ? saved.session : null
    const next = resume ? restoreStudyRun(resume)
      : questions ? newRun(questions.map(item => shuffleQuestion({ ...item, placement: undefined })), source) : null
    if (!next?.queue.length) return
    await prepareCourses([...next.queue, ...next.pendingQuestions ?? []])
    studyScope.value = 'practice'
    studyRevision.value = saved.revision
    lesson.value = undefined
    if (resume?.format === 2) run.value = next
    else await persist(next, undefined, !resume)
    window.scrollTo(0, 0)
  })
}

function playCurrent(manual = false) {
  const item = current.value
  if (!item || (!manual && (feedback.value || (item.kind !== 'listen' && !autoPronounce.value)))) return
  if (item.kind === 'trace') {
    const value = glyph(item.key)
    if (hasStandalonePronunciation(value)) speakKana(item.key, manual)
    else {
      const data = activeCourse.value
      const id = question.value?.lessonId
      const context = data?.lessons.find(item => item.id === id)?.activities.find(item =>
        item.type === 'word' && data.words[item.word]?.reading.includes(value) &&
        ((run.value?.source === 'lesson' && question.value?.placement !== 'warmup') ||
          progress.value.knowledgeByStage[question.value!.stageId]?.includes('word/' + item.word)))
      if (context?.type === 'word') speakWord(context.word, manual)
      else if (manual) audioNote.value = '这个字形在词中练读。'
    }
  } else if (item.kind === 'word' || item.kind === 'input') speakWord(item.key, manual)
  else if (item.kind === 'sentence' && currentSentence.value?.type === 'sentence') {
    void speak(currentSentence.value.text, activeCourse.value?.assets['sentence/' + item.key], manual)
  }
  else if (item.kind === 'beat' && item.word) speakWord(item.word, manual)
  else if (item.kind === 'listen' || (manual && item.kind === 'read' && feedback.value)) speakKana(item.target, manual)
}

function glyph(key: string) { return activeCourse.value?.kana[key]?.[0] ?? key }
function reading(key: string) { return activeCourse.value?.kana[key]?.[1] ?? key }
function speakKana(key: string, manual = true) {
  const value = glyph(key)
  if (hasStandalonePronunciation(value)) void speak(value, activeCourse.value?.assets[`sound/${key}`], manual)
}
function speakWord(key: string, manual = true) {
  const word = activeCourse.value?.words[key]
  if (word) void speak(word.reading, activeCourse.value?.assets[`word/${key}`], manual)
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
  inputDraft.flush()
  clearWrongPair()
  sounds.cancelSpeech()
  if (result.value) sounds.stopSound()
  stopAudio()
  lookupDialog.value?.close()
  tab.value = page
  error.value = ''
  run.value = undefined
  celebrationId.value = undefined
  lesson.value = undefined
  if (page === 'practice') void Promise.all([loadPracticeData(), reloadStudyOverview()]).catch(cause => { error.value = describeError(cause) })
  if (page === 'home') void reloadStudyOverview().catch(cause => { error.value = describeError(cause) })
  window.scrollTo(0, 0)
}

function playClick(event: MouseEvent) {
  sounds.prime()
  if (event.target instanceof Element && event.target.closest('button[data-study-click]:enabled')) {
    sounds.play('click')
  }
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
function isInProgress(id: string) { return activeLessons.value.includes(stageId.value + '/' + id) || !!rowFor(id)?.session }
function unlocked(item: Lesson) { return completed.value.includes(item.id) || isInProgress(item.id) || item.requires.every(id => completed.value.includes(id)) }

function lessonNodeStatus(item: Lesson) {
  if (completed.value.includes(item.id)) return pending.value[stageId.value + '/' + item.id] ? '待巩固' : '已完成'
  if (isInProgress(item.id)) return '学习中'
  return unlocked(item) ? '可开始' : '未解锁'
}

function supplementCount(item: Lesson) {
  return course.value && completed.value.includes(item.id) ? supplementSteps(course.value, item, known.value).length : 0
}

async function start(id: string, supplement = false) {
  const item = course.value?.lessons.find(entry => entry.id === id)
  if (!item || !unlocked(item)) return
  if (result.value) sounds.stopSound()
  if (!user.value) {
    go('profile')
    launchAfterLogin.value = id
    return
  }
  await perform(async () => {
    const previous = rowFor(id)
    const scope = ['lesson', stageId.value, id].join(':')
    const [saved, latest] = await Promise.all([readStudy(scope), refreshCourse()])
    const resume = saved.session && !saved.session.finished ? saved.session : null
    const version = resume?.queue[0]?.version ?? (previous?.session ? previous.version : latest.version)
    const data = version === latest.version ? latest : await api<Course>('/api/courses/' + stageId.value + '?version=' + version)
    const active = data.lessons.find(entry => entry.id === id)
    if (!active) throw new ApiError(404, 'lesson_not_found')
    const isSupplement = resume?.supplement ?? previous?.session?.supplement ?? supplement
    const replay = !isSupplement && Boolean(previous?.completed || saved.session?.finished)
    let next: StudyRun
    let legacyEvent: StudyEvent | undefined
    if (resume) next = restoreStudyRun(resume, replay)
    else if (previous?.session?.steps?.length) {
      next = restoreLegacy(previous.session, stageId.value, id, version, replay)
      legacyEvent = next.feedback ?? undefined
      if (legacyEvent) legacyEvent.expected = expectedAnswer(legacyEvent.question, data)?.slice(0, 512)
    } else {
      const steps = supplement ? supplementSteps(data, active, known.value) : buildSteps(data, active, known.value)
      const originals = studyQuestions(steps, stageId.value, id, version)
      const queue = supplement || replay ? originals : await addLessonWarmup(originals, data, active, stageId.value, known.value)
      next = newRun(queue, 'lesson', { supplement, replay })
    }
    if (!next.queue.length) return
    courseVersions.value[stageId.value + '/' + version] = data
    studyScope.value = scope
    studyRevision.value = saved.revision
    lesson.value = active
    if (next === resume) run.value = next
    else await persist(next, legacyEvent, !resume)
    if (next.finished) await loadProfile()
    else if (!activeLessons.value.includes(stageId.value + '/' + id)) activeLessons.value.push(stageId.value + '/' + id)
    window.scrollTo(0, 0)
  })
}

async function togglePronunciation() {
  if (!user.value) {
    autoPronounce.value = !autoPronounce.value
    try { localStorage.setItem(guestPronunciationKey, autoPronounce.value ? 'on' : 'off') } catch { /* Storage may be unavailable. */ }
    return
  }
  await perform(async () => {
    const preference = await api<{ autoPronounce: boolean }>('/api/study/preferences', 'PATCH', { autoPronounce: !autoPronounce.value })
    autoPronounce.value = preference.autoPronounce
  })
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
    autoPronounce.value = guestPronunciation()
    progress.value = { lessons: [], knowledgeByStage: {} }
    pending.value = {}
    activeLessons.value = []
    resumePractice.value = false
    weaknessQuestions.value = []
  })
}

function copyRun() { return JSON.parse(JSON.stringify(run.value)) as StudyRun }

async function saveOutcome(outcome: StudyOutcome, details: Pick<StudyEvent, 'answer' | 'score' | 'reason'> = {}, advanceNow = false) {
  if (busy.value || wrongPair.value || !run.value || !question.value || run.value.feedback) return
  if (advanceNow || outcome === 'revealed') sounds.cancelSpeech()
  await perform(async () => {
    const next = copyRun()
    const events = question.value?.kind === 'pair' && (outcome === 'skipped' || outcome === 'revealed')
      ? abandonPairs(next, outcome, reading)
      : recordOutcome(next, outcome, { ...details, expected: outcome === 'retry_available' ? undefined : expected.value.slice(0, 512) || undefined })
    if (advanceNow) advanceRun(next)
    await persist(next, events, false, next.finished)
    const incorrectCuePlayed = (outcome === 'revealed' || outcome === 'skipped') && sounds.play('incorrect')
    if (isCorrectOutcome(outcome) || outcome === 'hint_correct' || outcome === 'incorrect' || outcome === 'hint_incorrect' || outcome === 'trace_failed') {
      const answerAudio = quiz.value && (autoPronounce.value || quiz.value.kind === 'listen') ? () => playFeedback(false) : undefined
      sounds.feedback(isCorrectOutcome(outcome) || outcome === 'hint_correct' ? 'correct' : 'incorrect', answerAudio)
    }
    if (!studiedToday.value) user.value = await api<User>('/api/me')
    if (!Array.isArray(events) && events.question.placement !== 'warmup' && (outcome === 'introduced' ||
      (events.question.kind === 'trace' && (['correct', 'hint_correct', 'skipped', 'revealed'].includes(outcome) ||
        (next.source === 'lesson' && !events.question.placement && ['incorrect', 'hint_incorrect'].includes(outcome)))))) {
      const stage = events.question.stageId
      progress.value.knowledgeByStage[stage] = [...new Set([...(progress.value.knowledgeByStage[stage] ?? []), ...events.question.knowledgeIds])]
    }
    if (next.finished) await afterFinish(incorrectCuePlayed)
    if (advanceNow) window.scrollTo(0, 0)
  })
}

function submitGraded(result: GradingResult, details: Pick<StudyEvent, 'answer' | 'score'> = {}) {
  if (result.outcome === 'invalid') return
  const outcome = !run.value?.hint || result.outcome === 'retry_available' ? result.outcome
    : isCorrectOutcome(result.outcome) ? 'hint_correct' : 'hint_incorrect'
  return saveOutcome(outcome, { ...details, reason: result.reason })
}

function choose(choice: string) {
  if (!quiz.value) return
  return submitGraded(gradeChoice(quiz.value.kind, choice, quiz.value.target), { answer: choice })
}

function playFeedback(manual = true) {
  if (quiz.value?.word) speakWord(quiz.value.word, manual)
  else if (quiz.value) speakKana(quiz.value.target, manual)
}

async function checkTrace() {
  if (!traceBoard.value || !written.value || busy.value || feedback.value) return
  const measured = traceBoard.value.check()
  if (!measured) return
  const { score, coverage } = measured
  const graded = gradeTrace(score, coverage, Boolean(run.value?.failedTrace))
  await submitGraded(graded, { score })
  if (graded.outcome === 'retry_available' && run.value?.failedTrace && !feedback.value && !error.value) traceBoard.value?.reset()
}

function clearWrongPair() {
  window.clearTimeout(pairReset)
  wrongPair.value = undefined
}

function selectPair(key: string) {
  if (!run.value || busy.value || wrongPair.value || feedback.value || run.value.matched.includes(key)) return
  run.value.pairChoice = key
  speakKana(key)
}

async function match(key: string) {
  if (!run.value || busy.value || wrongPair.value) return
  const next = copyRun()
  const choice = next.pairChoice
  const event = recordPair(next, key, reading)
  if (!event) return
  run.value.pairChoice = ''
  stopAudio()
  sounds.play(choice === key ? 'correct' : 'incorrect', choice === key)
  if (choice !== key) {
    wrongPair.value = { glyph: choice, option: key }
    pairReset = window.setTimeout(clearWrongPair, 500)
  }
  await perform(async () => {
    await persist(next, [event])
    if (!studiedToday.value) user.value = await api<User>('/api/me')
  })
}

function updateInput(value: string) {
  const attempt = run.value
  if (!attempt || busy.value || feedback.value || question.value?.kind !== 'input') return
  attempt.typed = value.slice(0, 128)
  attempt.draftVersion = Math.max(Date.now(), (attempt.draftVersion ?? 0) + 1)
  inputDraft.save({ scope: studyScope.value, id: attempt.id, cursor: attempt.cursor,
    revision: studyRevision.value, typed: attempt.typed, draftVersion: attempt.draftVersion })
}

function inputEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || composingInput.value) return
  event.preventDefault()
  if (event.repeat) return
  void submitInput()
}

function studyEnter(event: KeyboardEvent) {
  sounds.prime()
  if (run.value && event.repeat && !event.isComposing && event.keyCode !== 229 && !composingInput.value) event.preventDefault()
}

async function submitInput() {
  const attempt = run.value
  const item = question.value
  const data = activeCourse.value
  if (!attempt || item?.kind !== 'input' || !item.key || !data) return
  const graded = judgeInput({ answer: attempt.typed, expected: expected.value, kana: currentWord.value?.input,
    tokens: readingInputTokens(data, item.key), strict: item.strictRomaji, composing: composingInput.value,
    retried: attempt.inputRetried, reappearance: item.placement === 'reappearance' })
  await submitGraded(graded, { answer: attempt.typed })
}

function advanceRun(next: StudyRun) {
  const data = activeCourse.value
  const learned = new Set(progress.value.knowledgeByStage[question.value?.stageId ?? stageId.value] ?? [])
  // The learner has already seen every guide they reached, including a trace they formally failed.
  for (const item of next.queue.slice(0, next.cursor + 1)) {
    if (item.kind === 'trace' && item.key) learned.add(item.key)
  }
  nextQuestion(next, Math.random, data ? (item, wrongChoice) => adaptReappearance(item, wrongChoice, data, learned) : undefined)
}

async function advance() {
  if (!run.value || busy.value) return
  sounds.cancelSpeech()
  if (teaching.value && !feedback.value) {
    await saveOutcome('introduced', {}, true)
    return
  }
  await perform(async () => {
    const next = copyRun()
    advanceRun(next)
    await persist(next, undefined, false, next.finished)
    if (next.finished) await afterFinish()
    window.scrollTo(0, 0)
  })
}

async function afterFinish(afterIncorrect = false) {
  stopAudio()
  sounds.complete(afterIncorrect)
  await Promise.all([
    loadProfile(),
    refreshCourse(),
  ])
}

const lessonMap = ref<HTMLElement>()
const road = ref('')
watch([lessonMap, () => course.value?.lessons], ([element], _, onCleanup) => {
  road.value = ''
  if (!element) return
  const map = element
  const nodes = [...map.querySelectorAll('.node')]
  if (nodes.length < 2) return

  function drawRoad() {
    const origin = map.getBoundingClientRect()
    const centers = nodes.map(node => {
      const box = node.getBoundingClientRect()
      return { x: box.left - origin.left + box.width / 2, y: box.top - origin.top + box.height / 2 }
    })
    const [first, ...rest] = centers
    const segments = rest.map(({ x, y }, index) => {
      const previous = centers[index]
      const middle = (previous.y + y) / 2
      return `C${previous.x} ${middle} ${x} ${middle} ${x} ${y}`
    })
    road.value = [`M${first.x} ${first.y}`, ...segments].join(' ')
  }

  const observer = new ResizeObserver(drawRoad)
  observer.observe(map)
  map.querySelectorAll('.stop').forEach(stop => observer.observe(stop))
  onCleanup(() => observer.disconnect())
  drawRoad()
}, { flush: 'post' })

watch(() => question.value && run.value ? [run.value.id, run.value.cursor].join(':') : '', key => {
  clearWrongPair()
  stopAudio()
  sounds.cancelSpeech()
  written.value = false
  composingInput.value = false
  if (key) void nextTick(() => playCurrent())
}, { flush: 'post' })

watch([busy, () => question.value && run.value && `${run.value.id}:${run.value.cursor}`,
  () => feedback.value?.instanceId, activeCourse], () => {
  if (busy.value || !question.value || !activeCourse.value ||
      !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
  if (feedback.value) continueButton.value?.focus()
  else if (question.value.kind === 'input') romanInput.value?.focus()
}, { flush: 'post' })

onMounted(() => {
  void load()
  void loadProfile().catch(cause => { error.value = describeError(cause) })
})
onBeforeUnmount(clearWrongPair)
</script>

<style scoped>
.study-tools { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 10px; margin-top: 8px; }
.study-tools button { min-height: 44px; }
.study-feedback { display: grid; gap: 4px; overflow-wrap: anywhere; justify-items: center; }
.big.reading-glyph {
  font-family: "BIZ UDPGothic", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", Meiryo, sans-serif;
  font-weight: 400;
}
.soft-retry { background: #fff0d9; color: #804619; }
.study-feedback.needs-review { background: #fce3df; color: #8e312a; }
.pair-row { margin-block: 12px; }
.pair-row .option { min-height: 44px; min-width: 44px; padding-inline: 12px; }
.pair-row .option.selected { background: var(--mint); border-color: var(--teal); }
.pair-row .option.pair-wrong { background: #fce3df; color: #9e352b; border-color: #db776c; animation: pair-shake 300ms ease-in-out; }
@keyframes pair-shake {
  25%, 75% { transform: translateX(-3px); }
  50% { transform: translateX(3px); }
}
@media (prefers-reduced-motion: reduce) { .pair-row .option.pair-wrong { animation: none; } }
.option.excluded {
  flex-direction: column;
  gap: 2px;
  background: #eff3f1;
  color: var(--muted);
  box-shadow: none;
}
.option.excluded .choice-text { text-decoration: line-through; }
.choice-exclusion { font-size: 11px; line-height: 1; }
.study-keyboard {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  max-width: 460px;
  margin: 14px auto;
}
@media (max-width: 560px) {
  .roman-input { gap: 2px; }
  .study-keyboard { gap: 4px; margin-block: 8px; max-width: 350px; }
  .study-keyboard .option { flex-basis: 44px; min-width: 44px; padding: 0; }
}
.study-keyboard .option {
  flex: 0 0 44px;
  min-width: 44px;
  min-height: 44px;
  margin: 0;
  padding: 0;
  font-size: 20px;
}
.study-keyboard .option:disabled { opacity: .55; }
.lesson .action { flex-wrap: wrap; }
.result-error { position: fixed; z-index: 2; top: max(8px, env(safe-area-inset-top)); left: 50%; width: min(90%, 510px); transform: translateX(-50%); }
</style>

<template>
  <div class="learn-app" @click.capture="playClick" @pointerup.capture="sounds.prime()" @keydown.enter.capture="studyEnter">
    <LearnArt/>
    <header v-if="!run || result"><div class="wrap">
      <button class="brand" type="button" aria-label="日和首页" @click="go('home')"><svg aria-hidden="true"><use href="#dog"/></svg>日和</button>
      <nav aria-label="主导航">
        <button v-for="entry in tabs" :key="entry.page" :class="{ active: activeTab === entry.page }" :aria-current="tab === entry.page ? 'page' : undefined" :data-study-click="entry.page !== tab || run ? '' : undefined" type="button" @click="go(entry.page)"><Icon :name="entry.icon"/>{{ entry.label }}</button>
      </nav>
      <div id="days"><Icon name="fire"/>{{ user?.streak ?? 0 }} 天</div>
    </div></header>

    <main v-if="result && run">
      <p v-if="error" class="error result-error" role="alert">{{ error }}</p>
      <StudyResult :key="run.id" :run="run" :stage-completed="stageCompleted" :next="!!nextLesson" :busy="busy"
        :celebrate="celebrationId === run.id" :pending-labels="resultPendingLabels"
        @next="nextLesson && start(nextLesson.id)" @back="go(lesson ? 'home' : 'practice')"/>
    </main>
    <main v-else class="wrap">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <section v-if="run" class="lesson">
        <template v-if="current && activeCourse">
          <div class="line lesson-progress" :data-lesson-id="lesson?.id ?? question?.lessonId" :data-placement="question?.placement" :data-cursor="run.cursor">
            <button type="button" :disabled="busy" @click="go(lesson ? 'home' : 'practice')"><Icon name="close"/> 退出</button>
            <progress :max="lessonProgress.max" :value="lessonProgress.value" :aria-label="lesson ? '课程进度' : '练习进度'"/>
            <small>{{ Math.min(lessonProgress.value + 1, lessonProgress.max) }} / {{ lessonProgress.max }}</small>
          </div>
          <div class="card" :style="current.kind === 'input' ? { padding: '0 5px' } : undefined">
            <template v-if="current.kind === 'trace' && card">
              <h1>{{ current.supplement ? '先认识这个假名' : '跟着描一描' }}</h1>
              <p class="muted">{{ traceGuide.length }} 画　<button v-if="hasStandalonePronunciation(card[0])" type="button" lang="ja" @click="playCurrent(true)"><Icon name="sound"/> {{ card[0] }} · {{ card[1] }}</button><button v-else class="soft" type="button" @click="playCurrent(true)"><Icon name="sound"/> {{ card[0] }} · 播放例词</button></p>
              <StrokeBoard ref="traceBoard" :key="run.id + '/' + run.cursor" :paths="traceGuide" :disabled="busy || !!feedback" @ink="written = $event"/>
              <p v-if="!feedback && run.failedTrace" class="notice soft-retry" role="status">{{ run.lastTraceScore }} 分 · {{ (run.lastTraceScore ?? 0) >= 50 ? '接近通过' : '偏差较大' }}，请再描一次。</p>
            </template>
            <template v-else-if="current.kind === 'word' && currentWord">
              <h1>读一读这个词</h1>
              <img v-if="wordImage" :src="wordImage" class="word-art" alt="">
              <div class="big" lang="ja">{{ currentWord.display }}</div>
              <p class="muted">{{ currentWord.zh }}</p>
              <button class="soft" type="button" @click="speakWord(current.key)"><Icon name="sound"/> 播放整词</button>
            </template>
            <template v-else-if="current.kind === 'sentence' && currentSentence?.type === 'sentence'">
              <h1>听一听例句</h1>
              <p lang="ja" class="sentence-text">{{ currentSentence.text }}</p>
              <p class="muted">{{ currentSentence.zh }}</p>
              <button class="soft" type="button" @click="playCurrent(true)"><Icon name="sound"/> 播放整句</button>
            </template>
            <template v-else-if="current.kind === 'input' && currentWord">
              <h1>试着拼出这个词</h1>
              <button class="big" :style="{ fontSize: '54px', lineHeight: '1.1', margin: '4px 0' }" type="button" lang="ja" @click="speakWord(current.key)">{{ currentWord.display }}</button>
              <p class="muted" :style="{ margin: '2px 0 8px' }">{{ currentWord.zh }}</p>
              <label class="roman-input">输入罗马字<input ref="romanInput" v-model="inputValue" :disabled="busy || !!feedback" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="text" maxlength="128" @compositionstart="composingInput = true" @compositionend="composingInput = false" @keydown.enter="inputEnter"></label>
              <div class="study-keyboard" role="group" aria-label="罗马字练习键盘">
                <button v-for="key in promptKeys" :key="key" class="option" type="button" :disabled="busy || !!feedback || composingInput" @click="updateInput(run.typed + key)">{{ key }}</button>
              </div>
              <button class="soft" type="button" :disabled="busy || !!feedback || composingInput || !run.typed" @click="updateInput(run.typed.slice(0, -1))">退格</button>
              <p v-if="run.inputRetried && !feedback" class="notice soft-retry" role="status">请检查拼写，再试一次。</p>
            </template>
            <template v-else-if="current.kind === 'pair'">
              <h1>把假名和读音配成对</h1>
              <p class="muted">先选假名，再点对应的读音。</p>
              <div class="center pair-row" role="group" aria-label="假名">
                <button v-for="key in current.keys" :key="key" class="option" type="button" lang="ja"
                  :class="{ right: run.matched.includes(key), selected: !wrongPair && run.pairChoice === key, 'pair-wrong': wrongPair?.glyph === key }"
                  :aria-pressed="run.pairChoice === key" :disabled="busy || !!wrongPair || !!feedback || run.matched.includes(key)"
                  @click="selectPair(key)">{{ glyph(key) }}</button>
              </div>
              <div v-if="question" class="center pair-row" role="group" aria-label="罗马字">
                <button v-for="key in pairOptions(question)" :key="key" class="option" type="button"
                  :class="{ right: run.matched.includes(key), 'pair-wrong': wrongPair?.option === key }"
                  :disabled="busy || !!wrongPair || !!feedback || !run.pairChoice || run.matched.includes(key)"
                  @click="match(key)">{{ reading(key) }}</button>
              </div>
              <p v-if="!feedback" class="muted" role="status">{{ wrongPair ? '配对错误' : `还剩 ${current.keys.length - run.matched.length} 对` }}</p>
            </template>
            <template v-else-if="quiz">
              <h1>{{ quiz.kind === 'listen' ? '听音选字' : quiz.kind === 'read' ? '看字选读音' : quiz.prompt }}</h1>
              <button v-if="quiz.kind === 'listen'" class="soft listen" type="button" @click="speakKana(quiz.target)"><Icon name="sound"/> 播放读音</button>
              <div v-else-if="quiz.kind === 'read'" class="big reading-glyph" lang="ja">{{ glyph(quiz.target) }}</div>
              <button v-else-if="quiz.word && currentWord" class="big" type="button" lang="ja" @click="speakWord(quiz.word)">{{ currentWord.display }}</button>
              <div class="center">
                <button
                  v-for="choice in quiz.options" :key="choice" class="option"
                  :class="{ right: feedback && choice === quiz.target, wrong: feedback?.answer === choice && choice !== quiz.target, excluded: excludedChoice === choice }"
                  :disabled="busy || !!feedback || excludedChoice === choice" type="button" @click="choose(choice)"
                >
                  <span class="choice-text" :lang="quiz.kind === 'read' ? undefined : 'ja'">{{ quiz.kind === 'read' ? reading(choice) : glyph(choice) }}</span>
                  <span v-if="excludedChoice === choice" class="choice-exclusion">已排除</span>
                </button>
              </div>
            </template>
            <p v-if="audioNote" class="muted" role="status">{{ audioNote }}</p>
            <p v-if="run.hint && !feedback && !excludedChoice" class="notice" role="status">{{ hintText }}</p>
            <div v-if="feedback" class="notice study-feedback" :class="{ 'needs-review': !isCorrectOutcome(feedback.outcome) && feedback.outcome !== 'hint_correct' }" role="status">
              <strong>{{ feedbackLabel }}</strong>
              <span v-if="feedback.answer && ['incorrect', 'hint_incorrect'].includes(feedback.outcome)">你的答案 {{ answerLabel }}</span>
              <span v-if="current.kind === 'pair' && feedback.outcome === 'revealed'">正确配对 {{ remainingPairAnswers }}</span>
              <span v-if="feedback.expected && feedback.question.kind !== 'trace' && ['incorrect', 'hint_incorrect', 'revealed'].includes(feedback.outcome)">正确答案 {{ feedback.expected }}</span>
              <button v-if="quiz" class="soft" type="button" @click="playFeedback()"><Icon name="sound"/> 播放答案</button>
            </div>
            <div v-if="!feedback && !teaching" class="study-tools">
              <button v-if="current.kind !== 'trace'" class="hint" type="button" :disabled="busy || !!wrongPair" @click="saveOutcome('revealed')">查看答案</button>
              <button class="hint" type="button" :disabled="busy || !!wrongPair" @click="saveOutcome('skipped', {}, true)">跳过</button>
            </div>
            <div class="action" :style="current.kind === 'input' ? { marginTop: '-4px' } : undefined">
              <button v-if="feedback || teaching" ref="continueButton" class="primary" type="button" :disabled="busy" :data-study-click="isLastQuestion ? undefined : ''" @click="advance">{{ isLastQuestion ? '完成' : '继续' }}</button>
              <button v-else-if="current.kind === 'trace'" class="primary" type="button" :disabled="busy || !written" @click="checkTrace">检查书写</button>
              <button v-else-if="current.kind === 'input'" class="primary" type="button" :disabled="busy || composingInput || !run.typed.trim()" @click="submitInput">检查拼写</button>
            </div>
          </div>
        </template>
      </section>

      <section v-else-if="tab === 'home'" class="home">
        <div class="hero"><svg viewBox="0 0 420 200" aria-hidden="true"><use href="#land"/></svg><section><span class="pill">{{ stage?.grade ?? '一年级' }}</span><h1>{{ stageName }}入门</h1></section></div>
        <div v-if="sections.length > 1" class="stage-picker"><label>学习阶段 <select :value="stageId" :disabled="busy" @change="selectStage(($event.target as HTMLSelectElement).value)"><option v-for="entry in sections" :key="entry.id" :value="entry.id">{{ entry.grade }} · {{ entry.name }}</option></select></label></div>
        <p v-if="updatedCourse" class="status muted" role="status">课程已更新，学习记录已保留。</p>
        <p v-if="loading" class="status">正在加载课程…</p>
        <div v-else-if="loadError" class="status"><p role="alert">{{ loadError }}</p><button class="soft" type="button" @click="load">重新加载</button></div>
        <div v-else-if="course?.lessons.length" ref="lessonMap" class="path" :aria-busy="busy">
          <svg class="road" aria-hidden="true"><path :d="road" fill="none" stroke="#d4e4dc" stroke-dasharray="6 14" stroke-linecap="round" stroke-width="8"/></svg>
          <div v-for="(item, index) in course.lessons" :key="item.id" class="stop">
            <button
              class="node"
              :class="{ done: completed.includes(item.id), current: !completed.includes(item.id) && unlocked(item), 'needs-review': lessonNodeStatus(item) === '待巩固' }"
              :disabled="busy || !unlocked(item)"
              :aria-label="`第 ${index + 1} 关 ${item.title} · ${lessonNodeStatus(item)}`"
              type="button"
              data-study-click
              @click="start(item.id)"
            >{{ completed.includes(item.id) ? '✓' : lessonCards(item).map(glyph)[0] ?? index + 1 }}</button>
            <div><small>第 {{ index + 1 }} 关　<span lang="ja">{{ lessonCards(item).map(glyph).join('') }}</span></small><h3>{{ item.title }}</h3>
              <button v-if="unlocked(item)" class="primary" :disabled="busy" type="button" data-study-click @click="start(item.id)">{{ isInProgress(item.id) ? '继续学习' : completed.includes(item.id) ? '再练一次' : '开始学习' }} <Icon name="arrow"/></button>
              <small v-else><Icon name="lock"/> 完成前置关卡解锁</small>
              <button v-if="!isInProgress(item.id) && supplementCount(item)" class="supplement" type="button" :disabled="busy" data-study-click @click="start(item.id, true)">补充学习 · {{ supplementCount(item) }} 项</button>
            </div>
          </div>
        </div>
        <p v-else class="status">这个阶段还没有可学习的课程。</p>
      </section>

      <section v-else-if="tab === 'chart'" class="lesson">
        <div class="line between chart-heading"><h1>五十音图</h1><div class="center"><button :class="katakana ? 'soft' : 'primary'" type="button" :aria-pressed="!katakana" :data-study-click="katakana ? '' : undefined" @click="katakana = false">平假名</button><button :class="katakana ? 'primary' : 'soft'" type="button" :aria-pressed="katakana" :data-study-click="!katakana ? '' : undefined" @click="katakana = true">片假名</button></div></div>
        <p class="muted">点字听读音，跟着笔顺描写。</p>
        <div class="grid"><template v-for="(item, index) in chart" :key="index"><span v-if="item.glyph === ' '" aria-hidden="true"></span><button v-else class="option" type="button" @click="showKana(katakana ? String.fromCharCode(item.glyph.charCodeAt(0) + 96) : item.glyph, item.reading)"><span lang="ja">{{ katakana ? String.fromCharCode(item.glyph.charCodeAt(0) + 96) : item.glyph }}</span><small>{{ item.reading }}</small></button></template></div>
      </section>

      <PracticePage v-else-if="tab === 'practice'" :user="!!user" :grades="grades" :questions="weaknessQuestions" :resume="resumePractice" @start="startPractice" @resume="startPractice('weakness')" @home="go('home')"/>

      <SoundSettings v-else-if="tab === 'settings'" :settings="soundSettings" :auto-pronounce="autoPronounce" :busy="busy" @change="sounds.update" @pronunciation="togglePronunciation" @back="go('profile')"/>

      <AboutPage v-else-if="tab === 'about' || tab === 'licenses'" :licenses="tab === 'licenses'"/>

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
        <div v-if="user" class="card">
          <div class="line between"><h3>本周打卡</h3><small>{{ Number(user.today.slice(5, 7)) }} 月</small></div>
          <div class="week">
            <div v-for="day in dates" :key="day.label">
              {{ day.label }}
              <b :class="{ today: day.today, yes: user.checkins.includes(day.date) }">
                <span v-if="user.checkins.includes(day.date)" role="img" aria-label="已打卡">✓</span>
                <template v-else>{{ day.day }}</template>
              </b>
            </div>
          </div>
          <p v-if="!studiedToday" class="muted">完成一次学习即可打卡。</p>
        </div>
        <button class="soft" type="button" data-study-click @click="go('settings')">设置</button>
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
