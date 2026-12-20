import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import ts from 'typescript'

test('KanjiVG handwriting samples, tolerance and threshold', async () => {
  const data = await readFile(new URL('../docs/stroke-data.js', import.meta.url), 'utf8')
  const { paths } = JSON.parse(data.split('const strokeData = ')[1])
  const source = await readFile(new URL('../src/shared/handwriting.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
  const browser = await chromium.launch({ channel: process.env.HIYORI_CHROME_CHANNEL || 'chrome' })
  try {
    const page = await browser.newPage()
    const result = await page.evaluate(async ({ code, paths }) => {
      const { scoreHandwriting, sampleSvgStroke, handwritingGrade } = await import('data:text/javascript,' + encodeURIComponent(code))
      const sample = glyph => paths[glyph].map(d => {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        path.setAttribute('d', d)
        return sampleSvgStroke(path)
      })
      const guide = sample('あ')
      const transform = fn => guide.map(stroke => stroke.map(fn))
      const complex = sample('森')
      const one = sample('く')
      let seed = 7
      const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * 109
      const scribble = Array.from({ length: 5 }, () => Array.from({ length: 35 }, () => ({ x: random(), y: random() })))
      return {
        exact: scoreHandwriting(guide, guide),
        shifted: scoreHandwriting(guide, transform(({ x, y }) => ({ x: x + 3, y: y - 4 }))),
        scaled: scoreHandwriting(guide, transform(({ x, y }) => ({ x: 54.5 + (x - 54.5) * .94, y: 54.5 + (y - 54.5) * .94 }))),
        jitter: scoreHandwriting(guide, transform(({ x, y }, index) => ({ x: x + Math.sin(index * 1.2) * 1.7, y: y + Math.cos(index * 1.2) * 1.7 }))),
        part: scoreHandwriting(guide, guide.map(stroke => stroke.slice(0, Math.ceil(stroke.length / 2)))),
        missing: scoreHandwriting(guide, guide.slice(0, 1)),
        wrong: scoreHandwriting(guide, sample('め')),
        empty: scoreHandwriting(guide, []),
        tap: scoreHandwriting(guide, [[{ x: 40, y: 40 }, { x: 40.01, y: 40 }]]),
        scribble: scoreHandwriting(guide, scribble),
        repeated: scoreHandwriting(guide, [...guide, ...guide, ...guide]),
        reordered: scoreHandwriting(guide, [...guide].reverse()),
        one: scoreHandwriting(one, one),
        complex: scoreHandwriting(complex, complex),
        line: scoreHandwriting(complex, guide.slice(0, 1)),
        grades: [69, 70, 80, 90].map(handwritingGrade),
      }
    }, { code: outputText, paths })
    console.log('Handwriting samples', result)
    for (const key of ['exact', 'one', 'complex']) assert.equal(result[key], 100, key)
    for (const key of ['shifted', 'scaled', 'jitter', 'reordered']) assert.ok(result[key] >= 70, key)
    for (const key of ['part', 'missing', 'wrong', 'empty', 'tap', 'scribble', 'repeated', 'line']) assert.ok(result[key] < 70, key)
    assert.deepEqual(result.grades, ['未通过', '通过', '正确', '优秀'])
  } finally { await browser.close() }
})
