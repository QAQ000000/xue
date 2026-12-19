export type WordDraft = [id: string, display: string, meaning: string, answerIndex: number, prompt: string]

export type LessonDraft = {
  id: string
  title: string
  contrast: string
  input?: string
  words: WordDraft[]
}
