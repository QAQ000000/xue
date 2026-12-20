import { onBeforeUnmount, onMounted } from 'vue'

type Draft = { scope: string; id: string; cursor: number; revision: number; typed: string; draftVersion: number }

export function useInputDraft() {
  let pending: Draft | undefined
  let timeout: number | undefined

  function flush() {
    window.clearTimeout(timeout)
    if (!pending) return
    const draft = pending
    pending = undefined
    void fetch('/api/study/session/draft', {
      method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' },
      body: JSON.stringify(draft),
    }).catch(() => {})
  }

  function save(draft: Draft) {
    pending = draft
    window.clearTimeout(timeout)
    timeout = window.setTimeout(flush, 180)
  }

  onMounted(() => window.addEventListener('pagehide', flush))
  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', flush)
    flush()
  })
  return { save, flush }
}
