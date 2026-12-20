import { onBeforeUnmount, onMounted, ref } from 'vue'
import click from './sounds/click.wav?url'
import correct from './sounds/correct.wav?url'
import incorrect from './sounds/incorrect.wav?url'
import complete from './sounds/complete.wav?url'

const cues = {
  click: { url: click, setting: 'clicks' },
  correct: { url: correct, setting: 'answers' },
  incorrect: { url: incorrect, setting: 'answers' },
  complete: { url: complete, setting: 'completion' },
} as const

type Cue = keyof typeof cues
const key = 'hiyori:sound-settings'
const defaults = { enabled: true, clicks: true, answers: true, completion: true, volume: 60 }
export type SoundSettings = typeof defaults

function readSettings(): SoundSettings {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    return {
      enabled: value?.enabled !== false,
      clicks: value?.clicks !== false,
      answers: value?.answers !== false,
      completion: value?.completion !== false,
      volume: Number.isFinite(value?.volume) ? Math.round(Math.min(100, Math.max(0, value.volume))) : defaults.volume,
    }
  } catch {
    return { ...defaults }
  }
}

export function useStudySounds() {
  const settings = ref(readSettings())
  const buffers = new Map<Cue, AudioBuffer>()
  let context: AudioContext | undefined
  let active: AudioBufferSourceNode | undefined
  let activeGain: GainNode | undefined
  let activeCue: Cue | undefined
  let completionAfter: AudioBufferSourceNode | undefined
  let pendingSpeech: number | undefined
  let speechActive = false
  let scale = 1

  onMounted(() => {
    if (!window.OfflineAudioContext) return
    let decoder: OfflineAudioContext
    try { decoder = new OfflineAudioContext(1, 1, 48000) } catch { return }
    for (const name of Object.keys(cues) as Cue[]) {
      void fetch(cues[name].url).then(response => {
        if (!response.ok) throw new Error('sound unavailable')
        return response.arrayBuffer()
      }).then(bytes => decoder.decodeAudioData(bytes)).then(buffer => buffers.set(name, buffer)).catch(() => {})
    }
  })

  function prime() {
    if (!settings.value.enabled || !window.AudioContext) return
    try {
      context ??= new AudioContext()
      if (context.state !== 'running') void context.resume().catch(() => {})
    } catch {
      // Audio permissions and device output never block an exercise.
    }
  }

  function stopSound() {
    completionAfter = undefined
    active?.stop()
    active = undefined
    activeGain = undefined
    activeCue = undefined
  }

  function cancelSpeech() {
    window.clearTimeout(pendingSpeech)
    pendingSpeech = undefined
  }

  function soundGain(name: Cue) {
    const ducking = speechActive ? (name === 'incorrect' ? .6 : .22) : 1
    return settings.value.volume / 100 * scale * ducking
  }

  function play(name: Cue, pair = false) {
    const cue = cues[name]
    const prefs = settings.value
    const buffer = buffers.get(name)
    if (!prefs.enabled || !prefs[cue.setting] || !prefs.volume || context?.state !== 'running' || !buffer) return false
    // An incorrect answer still gets a cue while the prompt is speaking.
    if (speechActive && name !== 'incorrect') return false
    if (name === 'click' && activeCue && activeCue !== 'click') return false
    stopSound()
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = buffer
    scale = pair ? .65 : 1
    gain.gain.value = soundGain(name)
    source.connect(gain).connect(context.destination)
    source.onended = () => {
      if (active === source) {
        active = undefined
        activeGain = undefined
        activeCue = undefined
      }
      source.disconnect()
      gain.disconnect()
      if (completionAfter === source) {
        completionAfter = undefined
        play('complete')
      }
    }
    try {
      source.start()
      active = source
      activeGain = gain
      activeCue = name
      return true
    } catch {
      source.disconnect()
      gain.disconnect()
      return false
    }
  }

  function feedback(name: 'correct' | 'incorrect', pronounce?: () => void) {
    cancelSpeech()
    const played = play(name)
    if (pronounce && !speechActive) {
      if (played) pendingSpeech = window.setTimeout(pronounce, name === 'correct' ? 250 : 400)
      else pronounce()
    }
  }

  function complete(afterIncorrect = false) {
    if (afterIncorrect && activeCue === 'incorrect' && active) {
      completionAfter = active
      return
    }
    stopSound()
    play('complete')
  }

  function adjustGain() {
    if (!activeCue || !activeGain || !context) return
    activeGain.gain.setTargetAtTime(soundGain(activeCue), context.currentTime, .015)
  }

  function setSpeechActive(value: boolean) {
    speechActive = value
    adjustGain()
  }

  function update(value: SoundSettings) {
    settings.value = value
    if (!value.enabled || !value.volume || (activeCue && !value[cues[activeCue].setting])) stopSound()
    else adjustGain()
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Storage may be unavailable. */ }
  }

  onBeforeUnmount(() => {
    cancelSpeech()
    stopSound()
    void context?.close().catch(() => {})
  })

  return { settings, update, prime, play, feedback, complete, cancelSpeech, stopSound, setSpeechActive }
}
