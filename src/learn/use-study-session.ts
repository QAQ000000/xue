import { ref } from 'vue'
import type { StudyEvent, StudyQuestion } from '../shared/study'
import { api, ApiError } from './api'
import { mutationToken, restoreStudyRun, type SavedStudyRun, type StudyRun } from './study-run'
import { useStudyTime } from './use-study-time'

type SavedStudy = { revision: number; session: SavedStudyRun | null }
const studyUrl = '/api/study/session'

export function readStudy(scope: string) {
  return api<SavedStudy>(studyUrl + '?scope=' + encodeURIComponent(scope))
}

export function useStudySession(options: {
  refresh: () => Promise<unknown>
  prepareCourses: (questions: StudyQuestion[]) => Promise<void>
  completesStage: () => boolean
}) {
  const run = ref<StudyRun>()
  const studyRevision = ref(0)
  const studyScope = ref('')
  const syncFailed = ref(false)
  const celebrationId = ref<string>()
  const stageCompleted = ref(false)
  const studyTime = useStudyTime(() => !syncFailed.value && run.value && !run.value.finished
    ? { scope: studyScope.value, id: run.value.id, activeMs: run.value.activeMs } : undefined)

  async function syncStudy(mode: 'recover' | 'complete') {
    try {
      // Read the checkpoint first so the progress snapshot includes its completion.
      const saved = mode === 'recover' ? await readStudy(studyScope.value) : undefined
      const snapshot = saved?.session
      await Promise.all([
        options.refresh(),
        snapshot && options.prepareCourses([...snapshot.queue, ...snapshot.pendingQuestions ?? []]),
      ])
      if (saved) {
        const restored = snapshot && restoreStudyRun(snapshot)
        studyRevision.value = saved.revision
        celebrationId.value = undefined
        stageCompleted.value = false
        run.value = restored && (!restored.finished || snapshot?.finished) ? restored : undefined
        if (run.value) studyTime.synced(run.value.id, run.value.activeMs)
      }
      syncFailed.value = false
    } catch (cause) {
      syncFailed.value = true
      throw cause
    }
  }

  async function persist(next: StudyRun, event?: StudyEvent | StudyEvent[], restart = false, celebrate = false) {
    next.activeMs = studyTime.read(next.id) ?? next.activeMs
    const payload = {
      scope: studyScope.value, revision: studyRevision.value, mutationId: mutationToken(),
      session: next, ...(Array.isArray(event) ? { pairEvents: event } : { event }), complete: next.finished, restart,
    }
    const save = () => api<SavedStudy>(studyUrl, 'PUT', payload)
    let saved: SavedStudy
    try {
      // Reuse the mutation ID if the first response was lost.
      saved = await save().catch(cause => {
        if (cause instanceof ApiError) throw cause
        return save()
      })
      // An acknowledged retry can return a newer checkpoint saved on another device.
      if (saved.revision !== payload.revision + 1 || saved.session?.id !== next.id) {
        throw new ApiError(409, 'study_conflict')
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) await syncStudy('recover')
      throw cause
    }
    studyRevision.value = saved.revision
    studyTime.synced(saved.session.id, saved.session.activeMs)
    if (saved.session.finished) {
      stageCompleted.value = !next.supplement && options.completesStage()
      if (celebrate) celebrationId.value = next.id
    }
    run.value = restoreStudyRun(saved.session)
  }

  return { run, studyRevision, studyScope, syncFailed, celebrationId, stageCompleted, syncStudy, persist }
}
