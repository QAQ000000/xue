import { onBeforeUnmount, onMounted, watch } from 'vue'

type Attempt = { scope: string; id: string; activeMs?: number }
const idleMs = 60_000
const checkpointMs = 15_000
const tickMs = 5_000

export function useStudyTime(current: () => Attempt | undefined) {
  let attempt: Attempt | undefined
  let elapsed = 0
  let checkpoint = 0
  let lastTick = 0
  let lastActivity = 0
  let visible = false
  let interval: number | undefined

  function sample(now = Date.now()) {
    const gap = now - lastTick
    if (attempt && visible && gap > 0 && gap <= tickMs * 2) {
      elapsed += Math.max(0, Math.min(now, lastActivity + idleMs) - lastTick)
    }
    lastTick = now
    return elapsed
  }

  function save() {
    if (!attempt || sample() <= checkpoint) return
    const activeMs = elapsed
    const target = attempt
    void fetch('/api/study/session/time', {
      method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: target.scope, id: target.id, activeMs }),
    }).then(response => {
      if (response.ok && attempt === target) checkpoint = Math.max(checkpoint, activeMs)
    }).catch(() => {})
  }

  watch(() => current()?.id, () => {
    save()
    attempt = current()
    elapsed = checkpoint = attempt?.activeMs ?? 0
    lastTick = lastActivity = Date.now()
    visible = document.visibilityState === 'visible'
  }, { flush: 'sync' })

  function activity(event: Event) {
    if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return
    sample()
    lastActivity = lastTick
  }

  function visibility() {
    sample()
    visible = document.visibilityState === 'visible'
    if (visible) lastActivity = lastTick
    else save()
  }

  function pause() {
    save()
    visible = false
  }

  onMounted(() => {
    interval = window.setInterval(() => { if (sample() - checkpoint >= checkpointMs) save() }, tickMs)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', pause)
    window.addEventListener('pageshow', visibility)
    window.addEventListener('pointerdown', activity, { passive: true })
    window.addEventListener('pointermove', activity, { passive: true })
    window.addEventListener('keydown', activity)
  })

  onBeforeUnmount(() => {
    pause()
    window.clearInterval(interval)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('pagehide', pause)
    window.removeEventListener('pageshow', visibility)
    window.removeEventListener('pointerdown', activity)
    window.removeEventListener('pointermove', activity)
    window.removeEventListener('keydown', activity)
  })

  return {
    read: (id: string) => id === attempt?.id ? sample() : undefined,
    synced: (id: string, activeMs = 0) => {
      if (id === attempt?.id) {
        elapsed = Math.max(elapsed, activeMs)
        checkpoint = Math.max(checkpoint, activeMs)
      }
    },
  }
}
