<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { assessHandwriting, sampleSvgStroke } from '../shared/handwriting'

const props = defineProps<{ paths: string[]; disabled?: boolean }>()
const emit = defineEmits<{ ink: [value: boolean]; hint: [] }>()
const board = ref<SVGSVGElement>()
const demonstration = ref<SVGGElement>()
const guide = ref<SVGGElement>()
const drawing = ref<SVGGElement>()
const showing = ref(false)
const strokes = ref<string[]>([])
let pointer: number | undefined
let animations: Animation[] = []

function stop() {
  for (const animation of animations) animation.cancel()
  animations = []
  showing.value = false
}

async function play() {
  stop()
  emit('hint')
  showing.value = true
  await nextTick()
  let delay = 0
  for (const path of demonstration.value?.querySelectorAll('path') ?? []) {
    const length = path.getTotalLength()
    const duration = Math.max(300, length * 8)
    path.style.strokeDasharray = String(length)
    animations.push(path.animate([{ strokeDashoffset: length }, { strokeDashoffset: 0 }], { duration, delay, fill: 'both' }))
    delay += duration + 170
  }
}

function point(event: PointerEvent) {
  const matrix = board.value?.getScreenCTM()
  if (!matrix) return
  const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

function start(event: PointerEvent) {
  if (props.disabled || !event.isPrimary || event.button !== 0 || pointer !== undefined) return
  const location = point(event)
  if (!location) return
  stop()
  board.value?.setPointerCapture(event.pointerId)
  pointer = event.pointerId
  strokes.value.push(`M${location}l.01 0`)
}

function draw(event: PointerEvent) {
  if (pointer !== event.pointerId) return
  const location = point(event)
  if (location) strokes.value[strokes.value.length - 1] += `L${location}`
}

function end(event: PointerEvent) {
  if (pointer !== event.pointerId) return
  pointer = undefined
  void nextTick(emitInk)
}

function emitInk() {
  const paths = Array.from(drawing.value?.querySelectorAll('path') ?? [])
  emit('ink', paths.some(path => path.getTotalLength() >= 2.5))
}

function undo() {
  if (props.disabled || pointer !== undefined) return
  strokes.value.pop()
  void nextTick(emitInk)
}

function clear() {
  pointer = undefined
  strokes.value = []
  stop()
  emit('ink', false)
}

function check() {
  if (pointer !== undefined) return
  const read = (group?: SVGGElement) => Array.from(group?.querySelectorAll('path') ?? [], sampleSvgStroke)
  return assessHandwriting(read(guide.value), read(drawing.value))
}

defineExpose({ check, reset: clear })
watch(() => props.paths, stop)
onBeforeUnmount(stop)
</script>

<template>
  <div v-if="paths.length" class="board">
    <svg ref="board" viewBox="0 0 109 109" fill="none" stroke-linecap="round" stroke-linejoin="round" :stroke-width="paths.length > 8 ? 3.2 : paths.length > 5 ? 4 : 5.5" aria-label="描写区" @pointerdown="start" @pointermove="draw" @pointerup="end" @pointercancel="end" @lostpointercapture="end">
      <g ref="guide" stroke="#c3d8d3"><path v-for="(path, index) in paths" :key="index" :d="path"/></g>
      <g v-if="showing" ref="demonstration" stroke="#ec833d"><path v-for="(path, index) in paths" :key="index" :d="path"/></g>
      <g ref="drawing" stroke="#087f70" opacity=".87"><path v-for="(path, index) in strokes" :key="index" :d="path"/></g>
    </svg>
  </div>
  <p v-else class="muted">本字暂无笔顺素材。</p>
  <div v-if="paths.length" class="center traceTools">
    <button class="soft" type="button" @click="play">演示笔顺</button>
    <button class="soft" type="button" :disabled="disabled || !strokes.length" @click="undo">撤一笔</button>
    <button class="soft" type="button" :disabled="disabled" @click="clear">重写</button>
  </div>
  <div class="credit"><small>字形与笔顺取自 <a href="https://github.com/KanjiVG/kanjivg/releases/tag/r20260714">KanjiVG</a> © Ulrich Apel<br>提取笔画路径并调整线宽与动画，改编数据按 <a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a> 共享。</small></div>
</template>
