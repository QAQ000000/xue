import { onBeforeUnmount, ref } from 'vue'

export function usePronunciation(beforePlay: (manual: boolean) => void, onActivity: (active: boolean) => void) {
  const audioNote = ref('')
  const played = ref(false)
  let player: HTMLAudioElement | undefined
  let cleanup: (() => void) | undefined
  let timeout: number | undefined
  let generation = 0
  let priority: 'manual' | 'auto' | undefined

  function stopAudio() {
    generation++
    window.clearTimeout(timeout)
    cleanup?.()
    cleanup = undefined
    player?.pause()
    player = undefined
    priority = undefined
    onActivity(false)
    window.speechSynthesis?.cancel()
    audioNote.value = ''
    played.value = false
  }

  function speak(text: string, asset?: string, manual = true) {
    if (!manual && priority === 'manual') return
    beforePlay(manual)
    stopAudio()
    const current = generation
    priority = manual ? 'manual' : 'auto'
    function started() {
      if (current !== generation) return
      window.clearTimeout(timeout)
      played.value = true
      onActivity(true)
    }
    function finish(message = '') {
      if (current !== generation) return
      generation++
      window.clearTimeout(timeout)
      cleanup?.()
      cleanup = undefined
      played.value = !message
      audioNote.value = message
      priority = undefined
      onActivity(false)
    }
    function failed() {
      finish('读音播放失败，请重试。')
    }
    function useVoice() {
      if (current !== generation) return
      const synth = window.speechSynthesis
      const voice = synth?.getVoices().find(item => item.lang.toLowerCase().startsWith('ja'))
      if (!voice) {
        if (cleanup) return
        const missing = () => finish('暂无可用的日语语音。')
        if (!synth) return missing()
        // Some browsers populate the voice list asynchronously on first use.
        synth.addEventListener('voiceschanged', useVoice)
        cleanup = () => synth.removeEventListener('voiceschanged', useVoice)
        timeout = window.setTimeout(missing, 1200)
        return
      }
      cleanup?.()
      cleanup = undefined
      window.clearTimeout(timeout)
      try {
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.lang = 'ja-JP'
        utterance.rate = .82
        utterance.voice = voice
        utterance.onstart = started
        utterance.onend = () => finish()
        utterance.onerror = failed
        timeout = window.setTimeout(() => { failed(); synth.cancel() }, 5000)
        synth.speak(utterance)
      } catch { failed() }
    }
    if (!asset) return useVoice()

    const audio = new Audio(asset)
    player = audio
    const fallback = (cause?: unknown) => {
      if (current !== generation || player !== audio) return
      window.clearTimeout(timeout)
      player = undefined
      audio.pause()
      played.value = false
      onActivity(false)
      if (!manual && cause instanceof DOMException && cause.name === 'NotAllowedError') {
        finish('浏览器已阻止自动播放，请手动播放。')
      } else useVoice()
    }
    audio.onended = () => { if (player === audio) finish() }
    audio.onerror = fallback
    timeout = window.setTimeout(fallback, 5000)
    void audio.play().then(() => { if (player === audio) started() }, fallback)
  }

  onBeforeUnmount(stopAudio)
  return { audioNote, played, speak, stopAudio }
}
