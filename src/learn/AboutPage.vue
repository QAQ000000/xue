<script setup lang="ts">
import { version } from '../../package.json'
import Icon from './Icon.vue'

defineProps<{ licenses: boolean }>()
</script>

<template>
  <section class="mobilePage" :aria-label="licenses ? '开源许可与资源致谢' : '关于日和'">
    <template v-if="licenses">
      <RouterLink class="soft about-back" :to="{ name: 'about' }">返回关于日和</RouterLink>
      <h1>开源许可与资源致谢</h1>
      <section class="card license-card">
        <h2>字形与笔顺</h2>
        <p>字形与笔顺取自 <a href="https://github.com/KanjiVG/kanjivg/releases/tag/r20260714">KanjiVG r20260714</a> © Ulrich Apel。</p>
        <p>日和提取笔画路径并调整展示线宽和笔顺动画，改编数据按 <a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a> 共享。</p>
      </section>
      <section class="card license-card">
        <h2>五十音课程发音</h2>
        <p>真人录音来自 Lingua Libre 和 Kanji alive，由 <a href="https://www.kitsunebi.study/licenses/#audio">Kitsunebi</a> 处理。</p>
        <p>部分读音由 <a href="https://zunko.jp/con_ongen_kiyaku.html" lang="ja">VOICEVOX:四国めたん</a> 合成。</p>
        <p><a href="/course-audio-credits.txt">逐条发音来源与许可</a></p>
      </section>
      <a class="card settings-link" href="/sound-credits.txt">音效来源 <Icon name="arrow"/></a>
    </template>
    <template v-else>
      <RouterLink class="soft about-back" :to="{ name: 'settings' }">返回设置</RouterLink>
      <div class="about-brand">
        <svg aria-hidden="true"><use href="#dog"/></svg>
        <h1>日和</h1>
        <p class="muted">v{{ version }}</p>
      </div>
      <RouterLink class="card settings-link" :to="{ name: 'licenses' }">开源许可与资源致谢 <Icon name="arrow"/></RouterLink>
    </template>
  </section>
</template>

<style scoped>
.about-back { min-height: 44px; color: var(--ink); text-decoration: none; }
.about-brand { display: grid; justify-items: center; gap: 4px; padding: 22px 0 26px; }
.about-brand svg { width: 96px; height: 96px; }
.about-back + h1 { margin: 16px 0; font-size: clamp(22px, 6vw, 32px); }
.license-card p { margin-top: 10px; }
.license-card a { color: var(--teal); text-underline-offset: 2px; }
</style>
