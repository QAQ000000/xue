const assert = require('node:assert/strict')
const plan = require('./grade1.json')
const pilot = require('./pilot.json')

function check(data) {
  assert.equal(data.courseId, plan.id)
  assert.equal(data.version, plan.version)
  const chars = Object.values(plan.kanjiGroups).join('')
  const reference = '一右雨円王音下火花貝学気九休玉金空月犬見五口校左三山子四糸字耳七車手十出女小上森人水正生青夕石赤千川先早草足村大男竹中虫町天田土二日入年白八百文木本名目立力林六'
  assert.deepEqual([...chars].sort(), [...reference].sort())
  const basic = group => Object.values(group).slice(0,10).join('')
  assert.equal(new Set(basic(plan.hiragana)).size, 46)
  assert.equal(basic(plan.katakana), [...basic(plan.hiragana)].map(c=>String.fromCharCode(c.charCodeAt(0)+96)).join(''))
  const completed = new Map()
  const media = new Set()
  for (const {id, requires, activities} of data.lessons) {
    assert(!completed.has(id) && plan.hiragana[id], id)
    const known = new Set()
    for (const dep of requires) {
      assert(completed.has(dep), id+' 缺前置关 '+dep)
      for (const key of completed.get(dep)) known.add(key)
    }
    const taught = []
    const tested = new Set()
    const glyph = key => {
      assert(known.has(key) && data.kana[key], id+' 未教 '+key)
      return data.kana[key][0]
    }
    assert.equal(activities.reduce((n,a)=>n+a.seconds,0),plan.minutesPerLesson*60)
    for (const a of activities) {
      if (a.type==='teachTrace') for (const key of a.items) {
        known.add(key)
        taught.push(key)
        media.add('sound/'+key)
        media.add('trace/'+key)
      }
      for (const [mode,answer,...choices] of a.questions??[]) {
        assert(['listen','read'].includes(mode))
        choices.forEach(glyph)
        assert(choices.includes(answer) && choices.length>=2 && new Set(choices).size===choices.length,id+' 选项错误')
        if (a.type==='challenge') tested.add(mode+'/'+answer)
      }
      for (const key of [a.word,a.optionalInput].filter(Boolean)) {
        const w=data.words[key]
        const allowed=[...known].map(glyph)
        for (const field of ['display','reading','input']) {
          assert(w[field].length && [...w[field]].every(c=>allowed.includes(c)), id+' 超纲 '+w[field])
        }
        media.add('word/'+key)
        if (a.type==='word') {
          a.choices.forEach(glyph)
          assert(a.choices.includes(a.answer))
          assert.equal(glyph(a.answer),w.reading[1])
        }
      }
    }
    assert.equal(taught.map(glyph).join(''),plan.hiragana[id])
    for (const key of taught) for (const mode of ['listen','read']) assert(tested.has(mode+'/'+key))
    completed.set(id,known)
  }
  assert(completed.has('h01') && completed.has('h02'))
  return [...media].filter(key=>!data.assets[key])
}

const missing=check(pilot)
console.log('大纲与两关样题校验通过，待补素材 '+missing.length+' 项')
for (const change of [
  d=>d.lessons[1].requires=[],
  d=>d.words.home.display='家',
  d=>d.lessons[0].activities[1].questions[0][2]='ka'
]) {
  const copy=structuredClone(pilot)
  change(copy)
  assert.throws(()=>check(copy),/未教|超纲/)
}
console.log('已验证拦截缺少前置知识、提前出现汉字和超纲干扰项')
if (process.argv.includes('--release') && (missing.length || pilot.status!=='approved')) {
  console.error('暂缓发布。审核状态 '+pilot.status+'，缺少 '+missing.join('、'))
  process.exitCode=1
}
