const wordContextKana = new Set('をヲぢヂづヅっッーゃゅょャュョ')

export function hasStandalonePronunciation(glyph: string) {
  return !wordContextKana.has(glyph)
}
