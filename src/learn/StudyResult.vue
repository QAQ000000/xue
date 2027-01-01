<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { assessedItems, type StudyRun } from './study-run'
import StudyCelebration from './StudyCelebration.vue'

const props = defineProps<{
  run: StudyRun; stageCompleted: boolean; next: boolean; busy: boolean; celebrate: boolean; pendingLabels: string[]
}>()
const emit = defineEmits<{ next: []; back: [] }>()
const stats = computed(() => props.run.stats)
const items = computed(() => assessedItems(stats.value))
const perfect = computed(() => items.value > 0 && stats.value.firstCorrect === items.value && !stats.value.pending)
const mode = computed(() => {
  if (props.run.source === 'weakness') return 'weakness'
  if (props.run.source === 'mistakes') return 'review'
  if (props.run.supplement) return 'supplement'
  if (props.stageCompleted) return 'stage'
  if (perfect.value) return 'perfect'
  return stats.value.pending ? 'pending' : 'lesson'
})
const title = computed(() => ({ weakness: '强化完成！', review: '复习完成！', supplement: '补学完成！',
  stage: '阶段完成！', perfect: '完美通关！', lesson: '闯关成功！', pending: '本关完成！' })[mode.value])
const accuracy = computed(() => items.value ? Math.round(stats.value.firstCorrect * 100 / items.value) : null)
const seconds = computed(() => typeof props.run.activeMs === 'number' ? Math.floor(props.run.activeMs / 1000) : null)
const detailRows = computed(() => [
  ['首次独立答对', items.value ? `${stats.value.firstCorrect} / ${items.value}` : 0],
  ['首次错误', stats.value.firstWrong], ['使用提示', stats.value.hints],
  ['原地重试答对', stats.value.immediateRetryCorrect],
  ['关内重现答对', stats.value.reappearanceCorrect],
  ['查看答案', stats.value.revealed], ['主动跳过', stats.value.skipped],
  ['首次配对正确率', stats.value.pairs?.total ? `${Math.round(stats.value.pairs.firstCorrect * 100 / stats.value.pairs.total)}%（${stats.value.pairs.firstCorrect} / ${stats.value.pairs.total}）` : 0],
  ['首次配对错误', stats.value.pairs?.firstWrong], ['重试配对正确', stats.value.pairs?.retryCorrect],
].filter(([, value]) => value))
const back = computed(() => props.run.source === 'lesson' ? '返回地图' : '返回练习')
const heading = ref<HTMLElement>()
const sheet = ref<HTMLDialogElement>()
const entrance = ref(false)
const progress = ref(1)
let frame = 0
let motion: MediaQueryList | undefined

function finishAnimation() {
  cancelAnimationFrame(frame)
  entrance.value = false
  progress.value = 1
}

function onMotionChange() { if (motion?.matches) finishAnimation() }

function animate(now: number, start: number) {
  const phase = Math.max(0, Math.min(1, (now - start - 1370) / 630))
  progress.value = 1 - (1 - phase) ** 2
  if (phase < 1) frame = requestAnimationFrame(time => animate(time, start))
}

function timeText(value: number | null) {
  if (value === null) return '—'
  const count = Math.round(value * progress.value)
  return `${Math.floor(count / 60)}:${String(count % 60).padStart(2, '0')}`
}

onMounted(() => {
  heading.value?.focus({ preventScroll: true })
  motion = matchMedia('(prefers-reduced-motion: reduce)')
  motion.addEventListener('change', onMotionChange)
  if (motion.matches || !props.celebrate) return
  const start = performance.now()
  entrance.value = true
  progress.value = 0
  frame = requestAnimationFrame(time => animate(time, start))
})
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  motion?.removeEventListener('change', onMotionChange)
})
</script>

<template>
  <section class="study-result" :class="{ arriving: entrance }" aria-labelledby="result-title" @click.capture="finishAnimation">
    <div class="result-content">
      <div class="mascot"><StudyCelebration :mode="mode" :play="entrance"/></div>
      <h1 id="result-title" ref="heading" tabindex="-1">{{ title }}</h1>
      <dl class="metrics">
        <div class="metric gold">
          <dt aria-label="完成题目，按学习活动数量计算">完成题目 <small aria-hidden="true">活动</small></dt>
          <dd>
            <svg viewBox="0 0 28 28" aria-hidden="true"><path d="m14 2 3.5 7.4 8.2 1.2-5.8 5.7 1.4 8.2-7.3-3.9-7.3 3.9 1.4-8.2-5.8-5.7 8.2-1.2Z" fill="currentColor"/></svg>
            <strong :aria-label="String(stats.assessed)">{{ Math.round(stats.assessed * progress) }}</strong>
          </dd>
        </div>
        <div class="metric green">
          <dt aria-label="首次正确率，按实际考核项计算，跳过会计入未正确项">首次正确率 <small aria-hidden="true">考核项</small></dt>
          <dd>
            <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 13a10 10 0 1 1-8-9M18.5 13a5 5 0 1 1-4-4M14 14l7-7m0 0V3m0 4h4"/></svg>
            <strong :aria-label="accuracy === null ? '无考核题' : `${accuracy}%`">{{ accuracy === null ? '—' : `${Math.round(accuracy * progress)}%` }}</strong>
          </dd>
        </div>
        <div class="metric blue">
          <dt>学习用时</dt>
          <dd>
            <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="14" cy="16" r="9"/><path d="M11 3h6m-3 9v4l3 1m4-9 1.5-1.5"/></svg>
            <strong :aria-label="seconds === null ? '暂无记录' : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`">{{ timeText(seconds) }}</strong>
          </dd>
        </div>
      </dl>
      <button v-if="detailRows.length || stats.pending" type="button" class="details-button" aria-haspopup="dialog" @click="sheet?.showModal()">
        查看详情 <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
    </div>

    <div class="result-actions">
      <button v-if="next" type="button" class="primary" :disabled="busy" @click="emit('next')">继续下一关</button>
      <button type="button" :disabled="busy" :class="next ? 'return-link' : 'primary'" @click="emit('back')">{{ back }}</button>
    </div>

    <dialog ref="sheet" class="result-sheet" aria-labelledby="detail-title" @click.self="sheet?.close()">
      <div class="sheet-content">
        <div class="sheet-grip" aria-hidden="true"></div>
        <div class="sheet-title">
          <h2 id="detail-title">学习详情</h2>
          <button type="button" aria-label="关闭详情" autofocus @click="sheet?.close()">×</button>
        </div>
        <dl v-if="detailRows.length" class="detail-rows">
          <div v-for="[label, value] in detailRows" :key="label"><dt :aria-label="label === '首次独立答对' ? '首次独立答对，按实际考核项统计' : label === '首次配对正确率' ? '首次配对正确率，按配对项统计' : String(label)">{{ label }}</dt><dd>{{ value }}</dd></div>
        </dl>
        <div v-if="stats.pending" class="result-pending">
          <h3>待复习 · {{ stats.pending }} 题</h3>
          <ul v-if="pendingLabels.length"><li v-for="label in pendingLabels" :key="label" lang="ja">{{ label }}</li></ul>
        </div>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.study-result { --paper: #f8fbf6; --bottom: var(--dock, env(safe-area-inset-bottom, 0px)); display: flex; flex-direction: column; background: var(--paper); padding-bottom: var(--bottom); }
.result-content { flex: 1; display: flex; flex-direction: column; justify-content: center; width: min(100%, 538px); margin-inline: auto; padding: 8px max(14px, env(safe-area-inset-right)) 8px max(14px, env(safe-area-inset-left)); text-align: center; }
.mascot { position: relative; flex: 1 0 76px; width: min(100%, 390px); max-height: min(34dvh, 298px); margin-inline: auto; }
.mascot > svg { position: absolute; inset: 0; }
.study-result h1 { margin: 2px 0 clamp(18px, 4dvh, 30px); color: #145e4e; font-size: clamp(28px, 6vw, 46px); font-weight: 900; letter-spacing: .035em; outline: none; }
.metrics { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: clamp(6px, 2.3vw, 14px); margin: 0; }
.metric { --deep: #865100; --tint: #ffe3a1; --edge: #e8b958; display: flex; flex-direction: column; overflow: hidden; background: var(--tint); border: 2px solid var(--edge); border-radius: 17px; box-shadow: 0 3px var(--edge); color: var(--deep); }
.metric.green { --deep: #086b56; --tint: #c8eedc; --edge: #7fc6a5; }
.metric.blue { --deep: #176385; --tint: #d4ebf8; --edge: #8bc1df; }
.metric dt { margin-block: auto; padding: 7px 1px 6px; font-size: clamp(12px, 3.45vw, 16px); line-height: 1.3; font-weight: 800; }
.metric dt small { display: inline-block; font-size: max(12px, .85em); font-weight: 500; color: inherit; }
.metric dt small::before { content: '· '; }
@media (max-width: 480px) {
  .metric dt small { display: block; }
  .metric dt small::before { content: '按'; }
}
.metric dd { margin: 0; border-radius: 11px 11px 0 0; background: #fff; min-height: clamp(75px, 12dvh, 104px); display: grid; justify-items: center; align-content: center; gap: 2px; padding: 8px 0; }
.metric svg { width: clamp(22px, 4vw, 29px); height: auto; }
.metric strong { font-size: clamp(23px, 6vw, 34px); font-weight: 900; font-variant-numeric: tabular-nums; line-height: 1.12; }
.details-button { align-self: center; display: inline-flex; align-items: center; justify-content: center; gap: 6px; margin-top: 13px; color: var(--teal); min-height: 44px; padding-inline: 10px; }
@media (max-height: 660px) {
  .study-result h1 { font-size: 26px; margin-bottom: 12px; }
  .metric dd { min-height: 64px; padding-block: 4px; }
  .metric svg { width: 22px; }
  .metric strong { font-size: 23px; }
  .details-button { margin-top: 6px; }
}
.result-actions { position: sticky; bottom: var(--bottom); display: grid; gap: 2px; padding: 12px max(14px, env(safe-area-inset-right)) 11px max(14px, env(safe-area-inset-left)); background: var(--paper); border-top: 1px solid #deebe2; }
.result-actions button { width: min(100%, 510px); margin-inline: auto; min-height: 44px; }
.result-actions .primary { min-height: 49px; font-size: 17px; }
.result-actions .return-link { color: var(--teal); }
.result-sheet { position: fixed; inset: auto 0 0; margin: 0 auto; padding: 0; width: min(100%, 510px); max-width: none; max-height: calc(100dvh - 24px - env(safe-area-inset-top)); border: none; border-radius: 22px 22px 0 0; color: var(--ink); box-shadow: 0 -10px 40px #113d3124; }
.result-sheet::backdrop { background: #122e2c66; }
.sheet-content { padding: 11px max(18px, env(safe-area-inset-right)) calc(22px + env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left)); }
.sheet-grip { width: 34px; height: 4px; border-radius: 8px; background: var(--line); margin-inline: auto; }
.sheet-title { display: flex; align-items: center; justify-content: space-between; }
.sheet-title button { width: 44px; height: 44px; font-size: 23px; }
.detail-rows { margin: 0; }
.detail-rows div { display: flex; justify-content: space-between; padding-block: 9px; border-bottom: 1px solid var(--line); }
.detail-rows dd { margin: 0; font-variant-numeric: tabular-nums; font-weight: 700; }
.result-pending { margin-top: 14px; }
.result-pending ul { padding: 0; margin: 9px 0; display: flex; flex-wrap: wrap; gap: 6px; list-style: none; }
.result-pending li { background: var(--mint); color: var(--teal); padding: 4px 12px; border-radius: 40px; font-weight: 700; overflow-wrap: anywhere; }
.result-pending button { width: 100%; margin-top: 8px; }
.arriving h1 { animation: result-enter .33s .74s both; }
.arriving .metric { animation: result-enter .34s 1s both; }
.arriving .metric:nth-child(2) { animation-delay: 1.15s; }
.arriving .metric:nth-child(3) { animation-delay: 1.3s; }
@keyframes result-enter { from { opacity: 0; transform: translateY(9px) scale(.95); } to { opacity: 1; transform: none; } }
</style>
