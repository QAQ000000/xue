import { onBeforeUnmount, ref } from 'vue'

export function usePronunciation() {
  const audioNote = ref('')
  let player: HTMLAudioElement | undefined
  let speech: SpeechSynthesisUtterance | undefined
  let generation = 0

  function stopAudio() {
    generation++
    player?.pause()
    player = undefined
    speech = undefined
    window.speechSynthesis?.cancel()
    audioNote.value = ''
  }

  async function speak(text: string, asset?: string) {
    stopAudio()
    const current = generation
    if (asset) {
      player = new Audio(asset)
      try {
        await player.play()
        return
      } catch (cause) {
        if (current !== generation) return
        if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
          audioNote.value = '浏览器暂停了自动播放，请点播放。'
          return
        }
      }
    }
    const voice = window.speechSynthesis?.getVoices().find(item => item.lang.toLowerCase().startsWith('ja'))
    if (!voice) {
      audioNote.value = '暂无可用的日语音频，请参考读音提示。'
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    speech = utterance
    utterance.lang = 'ja-JP'
    utterance.rate = .82
    utterance.voice = voice
    utterance.onerror = event => {
      if (speech === utterance && !['canceled', 'interrupted'].includes(event.error)) {
        audioNote.value = '音频播放失败，请点播放重试。'
      }
    }
    window.speechSynthesis.speak(utterance)
  }

  onBeforeUnmount(stopAudio)
  return { audioNote, speak, stopAudio }
}
