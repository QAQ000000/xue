<script setup lang="ts">
const paths = {
  home: 'M3 10L12 3L21 10V21H15V14H9V21H3Z',
  user: 'M16 7A4 4 0 1 1 8 7A4 4 0 0 1 16 7M4 21Q4 14 12 14T20 21Z',
  grid: 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  fire: 'M10 2C15 6 14 10 17 11L19 7C26 20 13 26 6 20Q0 15 7 8L8 12Q12 9 10 2Z',
  pen: 'M3 21L5 15L17 3Q22 2 21 7L9 19ZM14 6L18 10M4 21H21',
  sound: 'M3 9H7L12 4V20L7 15H3ZM16 8Q20 12 16 16M19 5Q25 12 19 19',
  arrow: 'M9 5L16 12L9 19',
  lock: 'M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10',
  close: 'M5 5L19 19M19 5L5 19',
  pair: 'M3 5H10V16H3ZM14 8H21V19H14Z',
}
defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg class="ico" aria-hidden="true" viewBox="0 0 24 24" :fill="name === 'fire' ? '#ffad45' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="paths[name]"/></svg>
</template>
