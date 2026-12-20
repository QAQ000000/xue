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
  glyph_confusion: '字形混淆', sound_confusion: '发音混淆', pair_mismatch: '配对错误',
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
const detailCourse = ref<Course>()
const heading = ref<HTMLElement>()
let previousFocus: HTMLElement | null = null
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
    detailCourse.value = undefined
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

async function showDetail(item: StudyMistake, event: MouseEvent) {
  previousFocus = event.currentTarget as HTMLElement
  detail.value = item
  detailCourse.value = undefined
  await nextTick()
  heading.value?.focus()
  const { stageId, version } = item.question
  try {
    const course = await api<Course>('/api/courses/' + encodeURIComponent(stageId) + '?version=' + version)
    if (detail.value === item) detailCourse.value = course
  } catch { /* The saved answer is available independently of the course. */ }
}
function closeDetail() {
  detail.value = undefined
  detailCourse.value = undefined
  nextTick(() => previousFocus?.focus())
}
function displayKey(key: string) {
  const course = detailCourse.value
  return key.startsWith('word/') ? course?.words[key.slice(5)]?.display ?? key.slice(5) : course?.kana[key]?.[0] ?? key
}
function displayAnswer(answer: string) {
  const item = detail.value?.question
  if (item?.kind === 'input' || (item?.kind === 'pair' && item.target)) return answer
  if (item?.kind === 'read') return detailCourse.value?.kana[answer]?.[1] ?? answer
  return answer.split('→').map(displayKey).join(' → ')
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
      <h1 ref="heading" tabindex="-1">{{ kinds[detail.question.kind] || '练习' }}</h1>
      <div class="card">
        <p class="muted">{{ names.get(detail.question.stageId) }} · {{ detail.question.lessonId.toUpperCase() }}</p>
        <p v-if="detail.question.prompt">{{ detail.question.prompt }}</p>
        <dl>
          <dt>相关知识点</dt><dd lang="ja">{{ detail.question.knowledgeIds.map(displayKey).join('、') }}</dd>
          <template v-if="detail.expected"><dt>正确答案</dt><dd lang="ja">{{ detail.question.kind === 'read' ? detail.expected : displayAnswer(detail.expected) }}</dd></template>
          <template v-if="detail.lastAnswer"><dt>最近错误作答</dt><dd lang="ja">{{ displayAnswer(detail.lastAnswer) }}</dd></template>
          <template v-if="detail.lastErrorReason && reasons[detail.lastErrorReason]"><dt>最近错误类型</dt><dd>{{ reasons[detail.lastErrorReason] }}</dd></template>
          <dt>错题记录</dt><dd>答错 {{ detail.errors }} · 描写未通过 {{ detail.failures }} · 提示 {{ detail.hints }} · 查看答案 {{ detail.reveals }} · 跳过 {{ detail.skips }}</dd>
          <dt>跨日独立答对</dt><dd>{{ detail.streak }} / 3</dd>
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
            <option value="recent">最近错误</option><option value="errors">错误次数</option>
          </select></label>
        </div>
        <p v-if="busy" role="status">正在加载错题…</p>
        <template v-else-if="!error && list">
          <p v-if="!list.items.length" class="muted">当前筛选下没有错题。</p>
          <template v-else>
            <ul class="mistake-list">
              <li v-for="item in list.items" :key="entryKey(item)">
                <button class="mistake-row" type="button" @click="showDetail(item, $event)">
                  <span><strong>{{ kinds[item.question.kind] || '练习' }}</strong><small>{{ names.get(item.question.stageId) }} · {{ item.question.lessonId.toUpperCase() }} · {{ item.question.knowledgeIds.join('、') }}</small></span>
                  <span>{{ item.errors + item.failures }} 次错误 <span aria-hidden="true">›</span></span>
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
.mistake-row { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 0; text-align: left; border-bottom: 1px solid var(--line); }
.mistake-row small { display: block; }
.practice-actions { justify-content: space-between; }
dt { font-weight: bold; margin-top: 12px; }
dd { margin: 2px 0; overflow-wrap: anywhere; }
</style>
