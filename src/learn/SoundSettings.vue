<script setup lang="ts">
import type { SoundSettings } from './use-study-sounds'

const props = defineProps<{ settings: SoundSettings; autoPronounce: boolean; busy: boolean }>()
const emit = defineEmits<{ change: [settings: SoundSettings]; pronunciation: []; back: [] }>()
const controls = [
  ['clicks', '点击音效'], ['answers', '答题音效'], ['completion', '通关音效'],
] as const

function change(key: keyof SoundSettings, value: boolean | number) {
  emit('change', { ...props.settings, [key]: value })
}
</script>

<template>
  <section class="mobilePage">
    <div class="settings-title">
      <button class="soft" type="button" @click="emit('back')">返回我的</button>
      <h1>设置</h1>
    </div>
    <div class="card">
      <h2>声音与反馈</h2>
      <label class="setting-row">自动播放读音
        <input type="checkbox" role="switch" :checked="autoPronounce" :disabled="busy" @change="emit('pronunciation')">
      </label>
      <label class="setting-row">界面音效
        <input type="checkbox" role="switch" :checked="settings.enabled" @change="change('enabled', ($event.target as HTMLInputElement).checked)">
      </label>
      <div v-if="settings.enabled">
        <label v-for="[key, label] in controls" :key="key" class="setting-row">{{ label }}
          <input type="checkbox" role="switch" :checked="settings[key]" @change="change(key, ($event.target as HTMLInputElement).checked)">
        </label>
        <label class="setting-row volume">音效音量
          <input type="range" min="0" max="100" :value="settings.volume" @input="change('volume', ($event.target as HTMLInputElement).valueAsNumber)">
          <output aria-hidden="true">{{ settings.volume }}%</output>
        </label>
      </div>
      <a href="/sound-credits.txt" class="credits">音效来源</a>
    </div>
  </section>
</template>

<style scoped>
.settings-title { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; }
.setting-row { display: flex; gap: 12px; align-items: center; justify-content: space-between; min-height: 50px; border-bottom: 1px solid var(--line); }
.setting-row input { margin: 0; accent-color: var(--teal); cursor: pointer; }
.setting-row input[type=checkbox] { appearance: none; position: relative; flex: none; width: 44px; min-height: 0; height: 26px; border: 1px solid #a4b8b3; border-radius: 999px; background: #e1eae7; }
.setting-row input[type=checkbox]::after { content: ''; position: absolute; inset: 3px auto 3px 3px; aspect-ratio: 1; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px #19373d35; }
.setting-row input[type=checkbox]:checked { background: var(--teal); border-color: var(--teal); }
.setting-row input[type=checkbox]:checked::after { inset-inline: auto 3px; }
.setting-row input:focus-visible { outline: 2px solid var(--teal); outline-offset: 3px; }
.setting-row input:disabled { opacity: .5; cursor: default; }
.volume input { flex: 1; min-width: 0; }
.volume output { min-width: 3em; text-align: end; }
.credits { display: inline-block; margin-top: 12px; font-size: 13px; color: var(--muted); }
</style>
