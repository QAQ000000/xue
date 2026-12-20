import { onBeforeUnmount, onMounted, ref } from 'vue'
import click from './sounds/click.wav?url'
import correct from './sounds/correct.wav?url'
import incorrect from './sounds/incorrect.wav?url'
import complete from './sounds/complete.wav?url'

const cues = {
  click: { url: click, volume: .25, setting: 'clicks' },
  correct: { url: correct, volume: .5, setting: 'answers' },
  incorrect: { url: incorrect, volume: .35, setting: 'answers' },
  complete: { url: complete, volume: .6, setting: 'completion' },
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
  let pendingSpeech: number | undefined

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
    active?.stop()
    active = undefined
    activeGain = undefined
    activeCue = undefined
  }

  function cancelSpeech() {
    window.clearTimeout(pendingSpeech)
    pendingSpeech = undefined
  }

  function play(name: Cue, speechActive: boolean, pair = false) {
    const cue = cues[name]
    const prefs = settings.value
    const buffer = buffers.get(name)
    if (speechActive || !prefs.enabled || !prefs[cue.setting] || !prefs.volume || context?.state !== 'running' || !buffer) return false
    if (name === 'click' && activeCue && activeCue !== 'click') return false
    stopSound()
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = buffer
    const level = cue.volume * prefs.volume / 100 * (pair ? .65 : 1)
    if (pair) {
      gain.gain.setValueAtTime(level, context.currentTime)
      gain.gain.setValueAtTime(level, context.currentTime + .10)
      gain.gain.linearRampToValueAtTime(0, context.currentTime + .14)
    } else gain.gain.value = level
    source.connect(gain).connect(context.destination)
    source.onended = () => {
      if (active === source) {
        active = undefined
        activeGain = undefined
        activeCue = undefined
      }
      source.disconnect()
      gain.disconnect()
    }
    try {
      source.start(0, 0, pair ? .14 : buffer.duration)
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

  function feedback(name: 'correct' | 'incorrect', speechActive: boolean, pronounce?: () => void) {
    cancelSpeech()
    if (speechActive) return
    const played = play(name, false)
    if (pronounce) {
      if (played) pendingSpeech = window.setTimeout(pronounce, name === 'correct' ? 250 : 400)
      else pronounce()
    }
  }

  function update(value: SoundSettings) {
    settings.value = value
    if (!value.enabled || !value.volume || (activeCue && !value[cues[activeCue].setting])) stopSound()
    else if (activeCue && activeGain && context) activeGain.gain.setTargetAtTime(cues[activeCue].volume * value.volume / 100, context.currentTime, .01)
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Storage may be unavailable. */ }
  }

  onBeforeUnmount(() => {
    cancelSpeech()
    stopSound()
    void context?.close().catch(() => {})
  })

  return { settings, update, prime, play, feedback, cancelSpeech, stopSound }
}
