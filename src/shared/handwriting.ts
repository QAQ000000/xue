export const HANDWRITING_PASS = 70
export const HANDWRITING_TOLERANCE = 7
export const HANDWRITING_MIN_COVERAGE = 0.62
export type Point = { x: number; y: number }
export type Stroke = Point[]

export function handwritingGrade(score: number) {
  if (score >= 90) return '优秀'
  if (score >= 80) return '正确'
  return score >= HANDWRITING_PASS ? '通过' : '未通过'
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const length = (stroke: Stroke) => stroke.slice(1).reduce((sum, point, i) => sum + distance(point, stroke[i]), 0)
const clamp = (value: number) => Math.max(0, Math.min(1, value))

function proximity(points: Stroke, reference: Stroke, tolerance: number) {
  return points.reduce((sum, point) => {
    const nearest = reference.reduce((best, sample) => Math.min(best, distance(point, sample)), Infinity)
    return sum + clamp((tolerance * 1.7 - nearest) / (tolerance * 1.1))
  }, 0) / points.length
}

function bounds(points: Stroke) {
  const x = points.map(point => point.x)
  const y = points.map(point => point.y)
  const left = Math.min(...x), right = Math.max(...x)
  const top = Math.min(...y), bottom = Math.max(...y)
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top }
}

// Both inputs are equally spaced samples in the SVG's 109 × 109 coordinate system.
export function scoreHandwriting(guide: Stroke[], ink: Stroke[]) {
  return assessHandwriting(guide, ink)?.score ?? 0
}

export function assessHandwriting(guide: Stroke[], ink: Stroke[]) {
  const expected = guide.filter(stroke => stroke.length > 1 && length(stroke) > 0)
  const drawn = ink.filter(stroke => stroke.length > 1 && length(stroke) >= 2.5)
  if (!expected.length || !drawn.length) return
  const standard = expected.flat()
  const written = drawn.flat()
  const coverage = proximity(standard, written, HANDWRITING_TOLERANCE)
  const adherence = proximity(written, standard, HANDWRITING_TOLERANCE)
  const a = bounds(standard), b = bounds(written)
  const placement = (clamp(1 - distance(a, b) / 32) + clamp(1 - Math.hypot(a.width - b.width, a.height - b.height) / 52)) / 2
  const consistency = expected.reduce((sum, stroke, index) => {
    const first = stroke[0], last = stroke[stroke.length - 1]
    const quality = drawn.reduce((best, candidate, drawingIndex) => {
      const endpointError = distance(first, candidate[0]) + distance(last, candidate[candidate.length - 1])
      const orientation = clamp(1 - endpointError / 38)
      const relativeOrder = 1 - Math.abs(index / expected.length - drawingIndex / drawn.length)
      return Math.max(best, orientation * (0.8 + relativeOrder * 0.2))
    }, 0)
    return sum + quality
  }, 0) / expected.length
  const standardLength = expected.reduce((sum, stroke) => sum + length(stroke), 0)
  const drawnLength = drawn.reduce((sum, stroke) => sum + length(stroke), 0)
  const lengthRatio = drawnLength / standardLength
  const score = 40 * coverage + 35 * adherence + 15 * placement + 10 * consistency
  // Avoid a high aggregate when a short stroke was omitted or the same path was traced repeatedly.
  const missedStroke = expected.some(stroke => proximity(stroke, written, HANDWRITING_TOLERANCE) < 0.45)
  const incomplete = coverage < HANDWRITING_MIN_COVERAGE || adherence < 0.58 || missedStroke || lengthRatio < 0.55 || lengthRatio > 1.85
  return {
    score: Math.min(incomplete ? HANDWRITING_PASS - 1 : 100, Math.round(score)),
    coverage,
  }
}

export function sampleSvgStroke(path: Pick<SVGPathElement, 'getTotalLength' | 'getPointAtLength'>): Stroke {
  const total = path.getTotalLength()
  const intervals = Math.min(300, Math.max(1, Math.ceil(total / 2)))
  return Array.from({ length: intervals + 1 }, (_, index) => {
    const { x, y } = path.getPointAtLength(total * index / intervals)
    return { x, y }
  })
}
