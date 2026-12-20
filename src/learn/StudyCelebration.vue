<script setup lang="ts">
import ShibaDog from './ShibaDog.vue'

defineProps<{ play: boolean; mode: string }>()
const confetti = [
  [31, 69, -38, -63, '#e9a748'], [72, 42, -23, -74, '#29a984'], [45, 137, -54, 35, '#72c8db'],
  [284, 53, 48, -60, '#e9a748'], [318, 115, 69, 1, '#29a984'], [288, 153, 49, 49, '#eb8f78'],
  [19, 106, -64, -10, '#eb8f78'], [241, 28, 23, -70, '#72c8db'], [114, 24, -12, -83, '#e9a748'],
]
</script>

<template>
  <svg class="celebration" :class="[mode, { playing: play }]" viewBox="0 0 340 232" aria-hidden="true">
    <ellipse class="halo" cx="170" cy="126" rx="117" ry="92" fill="#e9f6eb"/>
    <path class="orbit" d="M66 152C102 198 238 208 275 151" fill="none" stroke="#d4ebdd" stroke-width="2" stroke-dasharray="3 7" stroke-linecap="round"/>
    <path class="glint" d="M52 80q4 15 17 18-13 4-17 18-4-14-17-18 13-3 17-18Z" fill="#efb64c"/>
    <path class="glint" d="M275 53q3 13 15 16-12 3-15 15-3-12-15-15 12-3 15-16Z" fill="#52ad93"/>
    <circle cx="296" cy="137" r="4" fill="#76bdd0"/>
    <circle cx="83" cy="149" r="3" fill="#52ad93"/>
    <svg class="dog" x="68" y="26" width="204" height="204" viewBox="0 0 180 180" overflow="visible"><ShibaDog/></svg>
    <path v-if="mode === 'perfect' || mode === 'stage'" class="gold-star" d="m274 85 7 16 17 2-13 11 4 17-15-9-15 9 4-17-13-11 17-2Z" fill="#ffc75c" stroke="#be7818" stroke-width="2.5" stroke-linejoin="round"/>
    <g class="confetti">
      <rect v-for="([x, y, dx, dy, color], i) in confetti" :key="i" :class="{ extra: i > 5 }" :x="x" :y="y" :fill="String(color)" width="5" height="9" rx="2" :style="{ '--dx': `${dx}px`, '--dy': `${dy}px`, '--delay': `${i * 35}ms` }"/>
    </g>
  </svg>
</template>

<style scoped>
.celebration { width: 100%; height: 100%; display: block; overflow: visible; --jump: -22px; }
.perfect, .stage { --jump: -34px; }
.review { --jump: -13px; }
.confetti { opacity: 0; }
.extra { display: none; }
.perfect .extra, .stage .extra { display: inline; }
.dog :deep(g), .dog :deep(path), .dog :deep(ellipse), .glint, .gold-star, .confetti rect { transform-box: fill-box; transform-origin: center; }
.playing .dog :deep(.shiba-body) { animation: jump .96s cubic-bezier(.25,.6,.36,1) both; }
.playing .dog :deep(.shiba-shadow) { animation: shadow .96s ease both; }
.playing .dog :deep(.shiba-tail) { transform-origin: 12% 76%; animation: wag .22s ease-in-out .22s 5 alternate backwards, idle-wag 7s ease-in-out 3.5s infinite; }
.playing .dog :deep(.shiba-paw) { transform-origin: 92% 72%; animation: wave .29s ease-in-out .37s 3 alternate both; }
.playing .dog :deep(.shiba-head) { transform-origin: 50% 80%; animation: nod .56s ease .24s both; }
.playing .dog :deep(.shiba-ears) { transform-origin: center bottom; animation: ears .54s ease .24s both; }
.playing .dog :deep(.shiba-scarf) { transform-origin: 0% 0%; animation: flutter .52s ease .23s 2; }
.playing .dog :deep(.shiba-eyes) { animation: blink .35s ease 1.9s both, idle-blink 7s ease 3s infinite; }
.playing .glint, .playing .gold-star { animation: sparkle .84s .36s both; }
.playing .confetti { opacity: 1; }
.playing .confetti rect { animation: scatter 1.71s calc(.38s + var(--delay)) both; }
.playing.review .dog :deep(.shiba-paw) { animation-delay: .65s; }
.playing.weakness .dog :deep(.shiba-paw) { animation-duration: .34s; }
@keyframes jump { 0%, 100% { transform: none; } 17% { transform: translateY(5px) scale(1.04,.94); } 46% { transform: translateY(var(--jump)) rotate(-5deg); } 74% { transform: translateY(2px) scale(1.05,.96); } 87% { transform: translateY(-4px); } }
@keyframes shadow { 46% { transform: scaleX(.74); opacity: .08; } }
@keyframes wag { from { transform: rotate(11deg); } to { transform: rotate(-11deg); } }
@keyframes wave { from { transform: rotate(0); } to { transform: rotate(22deg) translateY(-5px); } }
@keyframes nod { 40% { transform: rotate(-8deg); } 74% { transform: rotate(4deg); } }
@keyframes ears { 50% { transform: scaleY(.92) rotate(2deg); } }
@keyframes flutter { 50% { transform: skewY(-12deg) rotate(-5deg); } }
@keyframes blink { 50% { transform: scaleY(.14); } }
@keyframes idle-blink { 0%, 5%, 100% { transform: none; } 2.5% { transform: scaleY(.14); } }
@keyframes idle-wag { 0%, 10%, 100% { transform: none; } 2.5%, 7.5% { transform: rotate(9deg); } 5% { transform: rotate(-9deg); } }
@keyframes sparkle { from { opacity: 0; transform: scale(.2) rotate(-28deg); } 55% { opacity: 1; transform: scale(1.18) rotate(12deg); } }
@keyframes scatter { 0% { opacity: 0; transform: translate(calc(var(--dx) * -.6), 25px) scale(.4); } 24% { opacity: 1; transform: translate(calc(var(--dx) * .2), calc(var(--dy) * .3)) rotate(60deg); } 66% { opacity: 1; } 100% { opacity: 0; transform: translate(var(--dx), 75px) rotate(185deg); } }
</style>
