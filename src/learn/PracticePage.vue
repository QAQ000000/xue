<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Course } from '../shared/course'
import type { MistakeStatus, StudyErrorReason, StudyKind, StudyMistake, StudyQuestion } from '../shared/study'
import { api, type Grade } from './api'

const props = defineProps<{ user: boolean; grades: Grade[]; questions: StudyQuestion[]; resume: boolean }>()
const emit = defineEmits<{ start: [source: 'mistakes' | 'weakness', questions: StudyQuestion[]]; resume: []; home: [] }>()

type MistakeList = {
  items: StudyMistake[]
  counts: Record<MistakeStatus, number>
  total: number
  page: number
  pageSize: number
}

const kinds: Partial<Record<StudyKind, string>> = {
  trace: '手写描摹', listen: '听音选字', read: '看字选读音',
  input: '罗马字拼写', beat: '单词拼读', pair: '假名配对',
}
const reasons: Partial<Record<StudyErrorReason, string>> = {
  choice_wrong: '选择错误', glyph_confusion: '字形混淆', sound_confusion: '发音混淆', pair_mismatch: '配对错误', spelling: '拼写错误',
  missing_character: '漏输字符', extra_character: '多输字符', character_order: '字符顺序',
  voicing: '清浊音或半浊音', long_vowel: '长音', gemination: '促音', contracted_sound: '拗音',
  trace_coverage: '描写覆盖不足', trace_similarity: '描写相似度不足',
}
const statuses: { value: MistakeStatus; name: string }[] = [
  { value: 'pending', name: '待复习' },
  { value: 'consolidating', name: '巩固中' },
  { value: 'mastered', name: '已掌握' },
]
const open = ref(false)
const detail = ref<StudyMistake>()
const courses = ref<Record<string, Course>>({})
const heading = ref<HTMLElement>()
const listElement = ref<HTMLUListElement>()
let previousFocus = ''
const status = ref<MistakeStatus>('pending')
const grade = ref('')
const stage = ref('')
const kind = ref('')
const sort = ref('recent')
const page = ref(1)
const pageSize = 10
const list = ref<MistakeList>()
const busy = ref(false)
const error = ref('')
const stages = computed(() => props.grades.filter(item => !grade.value || item.id === grade.value).flatMap(item => item.stages))
const names = computed(() => new Map(props.grades.flatMap(item => item.stages.map(stage => [stage.id, item.name + ' · ' + stage.name]))))
const total = computed(() => Object.values(list.value?.counts ?? {}).reduce((sum, count) => sum + count, 0))
const toReview = computed(() => (list.value?.counts.pending ?? 0) + (list.value?.counts.consolidating ?? 0))
const options = computed(() => ({ gradeId: grade.value, stageId: stage.value, kind: kind.value, sort: sort.value }))
let requestId = 0

function courseKey(question: StudyQuestion) { return `${question.stageId}/${question.version}` }

async function loadCourses(items: StudyMistake[]) {
  const versions = new Map(items.map(({ question }) => [courseKey(question), question]))
  await Promise.all([...versions].map(async ([key, { stageId, version }]) => {
    if (courses.value[key]) return
    try {
      courses.value[key] = await api<Course>('/api/courses/' + encodeURIComponent(stageId) + '?version=' + version)
    } catch { /* Historical content may be unavailable. Display the saved answer and known context. */ }
  }))
}

async function load() {
  const id = ++requestId
  if (!props.user) {
    list.value = undefined
    busy.value = false
    return
  }
  busy.value = true
  error.value = ''
  const params = new URLSearchParams({ ...options.value, page: String(page.value), pageSize: String(pageSize) })
  if (open.value) params.set('status', status.value)
  for (const [key, value] of Object.entries(options.value)) if (!value) params.delete(key)
  try {
    const result = await api<MistakeList>('/api/study/mistakes?' + params)
    if (open.value && id === requestId) await loadCourses(result.items)
    if (id === requestId) list.value = result
  } catch {
    if (id === requestId) error.value = '错题加载失败，请重试。'
  } finally {
    if (id === requestId) busy.value = false
  }
}

watch([() => props.user, open, status, grade, stage, kind, sort, page], load, { immediate: true })
watch(() => props.user, value => {
  if (!value) {
    open.value = false
    detail.value = undefined
    busy.value = false
    error.value = ''
  }
})

function showBook() {
  page.value = 1
  open.value = true
}
function closeBook() {
  grade.value = ''
  stage.value = ''
  kind.value = ''
  page.value = 1
  open.value = false
}
function chooseStatus(value: MistakeStatus) {
  status.value = value
  page.value = 1
}

async function showDetail(item: StudyMistake) {
  previousFocus = entryKey(item)
  detail.value = item
  await nextTick()
  heading.value?.focus()
}
function closeDetail() {
  detail.value = undefined
  nextTick(() => listElement.value?.querySelector<HTMLButtonElement>(`[data-entry-key="${CSS.escape(previousFocus)}"]`)?.focus())
}
function displayKey(course: Course | undefined, key: string) {
  return key.startsWith('word/') ? course?.words[key.slice(5)]?.display : course?.kana[key]?.[0]
}

function subject(item: StudyMistake) {
  const question = item.question
  const course = courses.value[courseKey(question)]
  const keys = question.target ? [question.target] : question.knowledgeIds
  const glyphs = keys.map(key => displayKey(course, key)).filter(Boolean)
  if (glyphs.length) return glyphs.join('、')
  return item.expected && /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+$/u.test(item.expected) ? item.expected : ''
}

function lessonLabel(item: StudyMistake) {
  const { stageId, lessonId } = item.question
  const lessons = courses.value[courseKey(item.question)]?.lessons
  const index = lessons?.findIndex(lesson => lesson.id === lessonId) ?? -1
  return index >= 0 && lessons ? `第${index + 1}关 · ${lessons[index].title}` : names.value.get(stageId) || '历史关卡'
}

function reviewReason(item: StudyMistake) {
  if (item.status === 'mastered') return '已掌握'
  return recordedReason(item)
}

function recordedReason(item: StudyMistake) {
  if (item.errors) return `${item.errors} 次答错`
  if (item.question.kind === 'trace' && item.failures) return '描写未通过'
  if (item.skips) return '已跳过'
  if (item.reveals) return '查看答案'
  if (item.hints) return '使用提示'
  return '待复习'
}

function history(item: StudyMistake) {
  const counts = [
    ['答错', item.errors], ['描写未通过', item.question.kind === 'trace' ? item.failures : 0],
    ['使用提示', item.hints], ['查看答案', item.reveals], ['跳过', item.skips],
  ] as const
  return counts.filter(([, count]) => count > 0).map(([label, count]) => `${label} ${count} 次`).join(' · ')
}

function reviewHistory(item: StudyMistake) {
  return item.hints + item.skips + item.reveals > 1 ? history(item) : recordedReason(item)
}

function lastAnswer(item: StudyMistake) {
  const answer = item.lastAnswer
  if (!answer || (!item.errors && !item.failures)) return ''
  const question = item.question
  if (question.kind === 'input' || question.kind === 'pair') return answer
  const course = courses.value[courseKey(question)]
  if (question.kind === 'read') return course?.kana[answer]?.[1] ?? ''
  return displayKey(course, answer) ?? (/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]+$/u.test(answer) ? answer : '')
}
function startBatch() {
  const questions = list.value?.items.map(item => item.question) ?? []
  if (questions.length) emit('start', 'mistakes', questions)
}
function entryKey(item: StudyMistake) {
  const { stageId, lessonId, id } = item.question
  return [stageId, lessonId, id].join('/')
}
</script>

<template>
  <section class="practice-page">
    <template v-if="detail">
      <button class="soft" type="button" @click="closeDetail">返回错题列表</button>
      <div class="card mistake-detail">
        <div class="mistake-heading">
          <p v-if="subject(detail)" class="mistake-subject" lang="ja">{{ subject(detail) }}</p>
          <h1 ref="heading" tabindex="-1">{{ kinds[detail.question.kind] || '练习' }}</h1>
          <p class="muted">{{ lessonLabel(detail) }}</p>
        </div>
        <p v-if="detail.question.prompt">{{ detail.question.prompt }}</p>
        <dl>
          <template v-if="detail.expected"><dt>正确答案</dt><dd><span lang="ja">{{ detail.expected }}</span></dd></template>
          <template v-if="lastAnswer(detail)"><dt>上次错误作答</dt><dd lang="ja">{{ lastAnswer(detail) }}</dd></template>
          <template v-if="detail.lastErrorReason && reasons[detail.lastErrorReason]"><dt>错误原因</dt><dd>{{ reasons[detail.lastErrorReason] }}</dd></template>
          <template v-if="!detail.errors && !detail.failures"><dt>复习原因</dt><dd>{{ reviewHistory(detail) }}</dd></template>
          <template v-else-if="history(detail)"><dt>错题记录</dt><dd>{{ history(detail) }}</dd></template>
          <dt>跨日独立答对</dt><dd class="mastery-progress"><span class="mastery-dots" aria-hidden="true"><i v-for="day in 3" :key="day" :class="{ filled: detail.streak >= day }"></i></span><span>{{ Math.min(detail.streak, 3) }} / 3</span></dd>
        </dl>
        <button v-if="resume" class="primary" type="button" data-study-click @click="emit('resume')">继续练习</button>
        <button v-else class="primary" type="button" data-study-click @click="emit('start', 'mistakes', [detail.question])">重练这道题</button>
      </div>
    </template>

    <template v-else-if="open">
      <button class="soft" type="button" @click="closeBook">返回练习</button>
      <h1>错题库</h1>
      <div class="card">
        <div class="practice-tabs" role="group" aria-label="错题状态">
          <button v-for="item in statuses" :key="item.value" class="soft" type="button" :aria-pressed="status === item.value" @click="chooseStatus(item.value)">
            {{ item.name }} {{ list?.counts[item.value] ?? 0 }}
          </button>
        </div>
        <div class="practice-filters">
          <label>年级<select v-model="grade" @change="stage = ''; page = 1">
            <option value="">全部年级</option><option v-for="item in grades" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select></label>
          <label>阶段<select v-model="stage" @change="page = 1">
            <option value="">全部阶段</option><option v-for="item in stages" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select></label>
          <label>题型<select v-model="kind" @change="page = 1">
            <option value="">全部题型</option><option v-for="(label, key) in kinds" :key="key" :value="key">{{ label }}</option>
          </select></label>
          <label>排序<select v-model="sort" @change="page = 1">
            <option value="recent">最近记录</option><option value="errors">错误次数</option>
          </select></label>
        </div>
        <p v-if="busy" role="status">正在加载错题…</p>
        <template v-else-if="!error && list">
          <p v-if="!list.items.length" class="muted">当前筛选下没有错题。</p>
          <template v-else>
            <ul ref="listElement" class="mistake-list">
              <li v-for="item in list.items" :key="entryKey(item)">
                <button class="mistake-row" type="button" :data-entry-key="entryKey(item)" @click="showDetail(item)">
                  <span v-if="subject(item)" class="mistake-glyph" lang="ja">{{ subject(item) }}</span>
                  <span class="mistake-copy"><strong>{{ kinds[item.question.kind] || '练习' }}</strong><small>{{ lessonLabel(item) }}</small></span>
                  <span class="mistake-reason">{{ reviewReason(item) }} <span aria-hidden="true">›</span></span>
                </button>
              </li>
            </ul>
            <div class="practice-actions">
              <button v-if="resume" class="primary" type="button" data-study-click @click="emit('resume')">继续练习</button>
              <button v-else-if="status !== 'mastered'" class="primary" type="button" data-study-click @click="startBatch">练习本页错题</button>
              <div v-if="list.total > pageSize" class="practice-pagination" aria-label="错题分页">
                <button class="soft" type="button" :disabled="page === 1" @click="page--">上一页</button>
                <span>{{ page }} / {{ Math.ceil(list.total / pageSize) }}</span>
                <button class="soft" type="button" :disabled="page * pageSize >= list.total" @click="page++">下一页</button>
              </div>
            </div>
          </template>
        </template>
      </div>
    </template>

    <template v-else>
      <h1>练习</h1>
      <div class="practice-cards">
        <section class="card">
          <h2>弱点强化</h2>
          <p v-if="questions.length">{{ questions.length }} 道题 · 约 {{ Math.max(1, Math.ceil(questions.length / 2)) }} 分钟</p>
          <p v-else>学完几道题后，这里会出现适合你的复习题。</p>
          <button v-if="resume" class="primary" type="button" data-study-click @click="emit('resume')">继续练习</button>
          <button v-else-if="user && questions.length" class="primary" type="button" data-study-click @click="emit('start', 'weakness', questions)">开始强化</button>
          <button v-else class="soft" type="button" data-study-click @click="emit('home')">去主线学习</button>
        </section>
        <section class="card">
          <h2>错题库 <small v-if="list">{{ total }} 题</small></h2>
          <p v-if="list && total">待复习 {{ toReview }} 题 · 已掌握 {{ list.counts.mastered }} 题</p>
          <p v-else-if="list" class="muted">暂无错题。</p>
          <p v-else-if="!user" class="muted">登录后可复习错题。</p>
          <button v-if="user" class="soft" type="button" data-study-click @click="showBook">查看错题</button>
        </section>
      </div>
    </template>
    <p v-if="error" class="notice" role="alert">{{ error }} <button class="soft" type="button" @click="load">重试</button></p>
  </section>
</template>

<style scoped>
.practice-page { max-width: 880px; margin-inline: auto; }
.practice-cards { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); }
.practice-cards h2 { margin: 0 0 10px; }
.practice-cards small, .mistake-row small { color: var(--muted); }
.practice-tabs, .practice-actions, .practice-pagination { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.practice-tabs [aria-pressed='true'] { background: var(--mint); color: var(--teal); }
.practice-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; margin-block: 14px; }
.practice-filters label { display: grid; gap: 4px; min-width: 0; font-size: .875rem; }
.practice-filters select { width: 100%; min-height: 44px; padding-inline: 8px; }
.mistake-list { list-style: none; padding: 0; }
.mistake-row { width: 100%; display: flex; align-items: center; gap: 8px; padding: 10px 0; text-align: left; border-bottom: 1px solid var(--line); }
.mistake-row small { display: block; }
.mistake-glyph { flex: none; display: grid; place-items: center; min-width: 44px; max-width: 30%; min-height: 44px; padding: 4px 6px; border-radius: 12px; background: var(--mint); font-size: 20px; overflow-wrap: anywhere; }
.mistake-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.mistake-reason { flex: none; max-width: 33%; font-size: 13px; text-align: right; }
.mistake-detail { margin-top: 16px; max-width: 560px; margin-inline: auto; }
.mistake-heading { text-align: center; margin-bottom: 16px; }
.mistake-heading h1 { font-size: 22px; }
.mistake-subject { font-size: 46px; font-weight: 700; overflow-wrap: anywhere; }
.mistake-detail dl { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: 12px 14px; margin: 18px 0 24px; }
.mistake-detail dt { font-weight: bold; margin: 0; }
.mistake-detail dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
.mistake-detail > .primary { display: block; margin: auto; }
.mastery-progress, .mastery-dots { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; }
.mastery-dots i { width: 12px; height: 12px; border: 2px solid var(--teal); border-radius: 50%; }
.mastery-dots .filled { background: var(--teal); }
.practice-actions { justify-content: space-between; }
</style>
