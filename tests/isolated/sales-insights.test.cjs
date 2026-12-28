// Period rules and ranking of the sales insights. No Adonis boot, no database.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const ts = require('typescript')
const cases = []
const test = (name, run) => cases.push({ name, run })

const source = fs.readFileSync(path.join(__dirname, '../../app/Services/SalesInsights.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } })
const module_ = { exports: {} }
new Function('module', 'exports', 'require', outputText)(module_, module_.exports,
  (name) => name === '@ioc:Adonis/Lucid/Database' ? { default: {} } : require(name))
const { parsePeriod, recentPeriod, topBy, needRestock } = module_.exports
const TODAY = '2026-12-28'

test('a period covers whole days, both ends included', () => {
  assert.deepEqual(parsePeriod('2026-12-01', '2026-12-28', TODAY), { start: '2026-12-01 00:00:00', before: '2026-12-29 00:00:00', days: 28 })
  assert.equal(parsePeriod('2026-12-28', '2026-12-28', TODAY).days, 1)
})
test('days that have not happened yet do not dilute the daily rate', () => {
  assert.equal(parsePeriod('2026-12-01', '2026-12-31', TODAY).days, 28)
})
test('bad, reversed and over-long periods are refused', () => {
  for (const [a, b] of [['x', '2026-12-01'], [undefined, undefined], ['2026-02-30', '2026-03-01'], ['2026-12-02', '2026-12-01'], ['2025-01-01', '2026-12-01']]) {
    assert.equal(parsePeriod(a, b, TODAY), null, `${a}..${b}`)
  }
  assert.ok(parsePeriod('2025-12-28', '2026-12-28', TODAY))
})
test('restock always looks at the last 30 days, today included', () => {
  assert.deepEqual(recentPeriod(TODAY), { start: '2026-11-29 00:00:00', before: '2026-12-29 00:00:00', days: 30 })
  assert.equal(recentPeriod('2027-01-01').start, '2026-12-03 00:00:00')
})
test('ranking keeps the ten highest and drops rows returned in full', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ id: i, amount: i }))
  const top = topBy(rows, 'amount')
  assert.equal(top.length, 10)
  assert.equal(top[0].amount, 14)
  assert.deepEqual(topBy([{ amount: 0 }], 'amount'), [])
})
test('restock lists what runs out within 14 days, soonest first', () => {
  const rows = [
    { product_id: 1, quantity: 60, warehouse_quantity: 10 }, // 2 a day, 5 days left
    { product_id: 2, quantity: 30, warehouse_quantity: 0 },
    { product_id: 3, quantity: 30, warehouse_quantity: 15 }, // 15 days left
    { product_id: 4, quantity: 0, warehouse_quantity: 0 },
  ]
  assert.deepEqual(needRestock(rows, 30).map((r) => [r.product_id, r.days_left]), [[2, 0], [1, 5]])
})

;(async () => {
  let passed = 0
  for (const { name, run } of cases) {
    try { await run(); passed++ } catch (error) { console.error('FAIL', name, String(error.message).split('\n')[0]) }
  }
  console.log(`${passed}/${cases.length} tests passed`)
  process.exitCode = passed === cases.length ? 0 : 1
})()
