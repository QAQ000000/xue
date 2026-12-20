import { onBeforeUnmount, ref } from 'vue'

export function usePronunciation(beforePlay: (manual: boolean) => void, onActivity: (active: boolean) => void) {
  const audioNote = ref('')
  let player: HTMLAudioElement | undefined
  let speech: SpeechSynthesisUtterance | undefined
  let generation = 0
  let priority: 'manual' | 'auto' | undefined

  function stopAudio() {
    generation++
    player?.pause()
    player = undefined
    speech = undefined
    priority = undefined
    onActivity(false)
    window.speechSynthesis?.cancel()
    audioNote.value = ''
  }

  async function speak(text: string, asset?: string, manual = true) {
    if (!manual && priority === 'manual') return
    beforePlay(manual)
    stopAudio()
    const current = generation
    priority = manual ? 'manual' : 'auto'
    onActivity(true)
    const ended = () => {
      if (current !== generation) return
      priority = undefined
      onActivity(false)
    }
    if (asset) {
      player = new Audio(asset)
      player.onended = ended
      player.onerror = ended
      try {
        await player.play()
        return
      } catch (cause) {
        if (current !== generation) return
        if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
          ended()
          audioNote.value = '浏览器暂停了自动播放，请点播放。'
          return
        }
      }
    }
    const voice = window.speechSynthesis?.getVoices().find(item => item.lang.toLowerCase().startsWith('ja'))
    if (!voice) {
      ended()
      audioNote.value = '暂无可用的日语音频，请参考读音提示。'
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    speech = utterance
    utterance.lang = 'ja-JP'
    utterance.rate = .82
    utterance.voice = voice
    utterance.onend = ended
    utterance.onerror = event => {
      ended()
      if (speech === utterance && !['canceled', 'interrupted'].includes(event.error)) {
        audioNote.value = '音频播放失败，请点播放重试。'
      }
    }
    window.speechSynthesis.speak(utterance)
  }

  onBeforeUnmount(stopAudio)
  return { audioNote, speak, stopAudio }
}
