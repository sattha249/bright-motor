// Runs the production log helper without booting Adonis.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { EventEmitter } = require('events')
const ts = require('typescript')
const cases = []
const test = (name, run) => cases.push({ name, run })

function compile(file) {
  const source = fs.readFileSync(path.join(__dirname, '../../app/Services', file), 'utf8')
  return ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
}
const errorMessage = {}
new Function('exports', compile('ErrorMessage.ts'))(errorMessage)

function harness(ctx = null) {
  const lines = []
  const push = (stream) => (line) => lines.push({ stream, line })
  const module = { exports: {} }
  vm.runInThisContext(`(function (module, exports, require, console) {${compile('Log.ts')}\n})`)(
    module, module.exports,
    (name) => ({ '@ioc:Adonis/Core/HttpContext': { get: () => ctx }, 'App/Services/ErrorMessage': errorMessage })[name] || require(name),
    { log: push('out'), warn: push('err'), error: push('err') })
  return { Log: module.exports.default, lines, last: () => lines[lines.length - 1] }
}
const fakeCtx = (over = {}) => ({
  request: { url: () => '/sell-logs', method: () => 'POST', qs: () => ({}), ip: () => '127.0.0.1', header: () => 'Dart/3.0' },
  response: { response: Object.assign(new EventEmitter(), { statusCode: 201 }) },
  auth: { user: { id: 3, role: 'truck' } }, ...over,
})

test('line has time, level, request id, user, event and fields', () => {
  const h = harness(fakeCtx())
  h.Log.info('sale.created', { saleId: 9, billNo: 'BMT-1', note: 'มี ช่องว่าง', skip: undefined, none: null })
  assert.match(h.last().line, /^\d{4}-\d\d-\d\dT[\d:.]+\+07:00 INFO  \[[0-9a-f]{8}\] user=3\(truck\) sale\.created saleId=9 billNo=BMT-1 note="มี ช่องว่าง" none=null$/)
  assert.equal(h.last().stream, 'out')
})
test('works outside a request', () => {
  const h = harness()
  h.Log.info('app.ready')
  assert.match(h.last().line, /INFO  \[-\] user=- app\.ready$/)
})
test('one request keeps one id', () => {
  const h = harness(fakeCtx())
  h.Log.info('a'); h.Log.info('b')
  const id = (l) => l.line.match(/\[(.+?)\]/)[1]
  assert.equal(id(h.lines[0]), id(h.lines[1]))
})
test('secrets are masked at any depth', () => {
  const h = harness()
  h.Log.info('x', { password: 'p1secret', body: { user: { password: 'p2secret', remember_me_token: 'p3secret' } }, Authorization: 'p4secret' })
  assert.ok(!/p\dsecret/.test(h.last().line))
})
test('newlines and terminal codes cannot forge a line', () => {
  const h = harness()
  h.Log.info('x', { name: 'a\n2026 ERROR fake', c: '\u001b[31mred' })
  assert.ok(!/[\n\u001b]/.test(h.last().line))
})
test('circular, huge and hostile values never throw', () => {
  const h = harness()
  const loop = {}; loop.self = loop
  h.Log.info('x', { loop, big: 'z'.repeat(100000), rows: Array.from({ length: 5000 }, (_, i) => ({ i })), n: BigInt(3) })
  h.Log.info('y', { get boom() { throw new Error('no') } })
  assert.equal(h.lines.length, 2)
  assert.ok(h.lines[0].line.length < 12000)
})
test('SQL errors log the database message, never the bound values', () => {
  const h = harness()
  const error = Object.assign(new Error("insert into users values ('$scrypt$hash') - Duplicate entry"), {
    code: 'ER_DUP_ENTRY', errno: 1062, sqlMessage: "Duplicate entry 'a' for key 'username'", sql: '$scrypt$hash' })
  h.Log.fail('user.register_failed', error)
  assert.match(h.last().line, / ERROR .*code=ER_DUP_ENTRY/)
  assert.ok(h.last().line.includes('for key') && h.last().line.includes('stack='))
  assert.ok(!h.last().line.includes('$scrypt'))
})
test('a dropped connection does not leak the bound values either', () => {
  const h = harness()
  h.Log.error('x', Object.assign(new Error("insert into `users` (`password`) values ('$scrypt$a - b') - Connection lost"), { code: 'PROTOCOL_CONNECTION_LOST' }))
  assert.ok(h.last().line.includes('message="Connection lost"'))
  assert.ok(!h.last().line.includes('$scrypt'))
})
test('fail separates business rejections from system failures', () => {
  const h = harness()
  h.Log.fail('a', Object.assign(new Error('out of stock'), { status: 409 })); assert.match(h.last().line, / WARN /)
  h.Log.fail('a', new Error('not enough')); assert.match(h.last().line, / WARN /)
  h.Log.fail('a', new TypeError('undefined')); assert.match(h.last().line, / ERROR /)
  h.Log.fail('a', undefined); assert.match(h.last().line, / ERROR /)
  assert.ok(h.lines.every((l) => l.stream === 'err'))
})
test('changes lists only edited columns with before and after', () => {
  const h = harness()
  const model = { $original: { sellPrice: '100', unit: 'pc', password: 'old' }, $dirty: { sellPrice: 120, password: 'new' } }
  h.Log.info('product.updated', { changes: h.Log.changes(model) })
  assert.ok(h.last().line.includes('{"sellPrice":{"from":"100","to":120},"password":"***"}'))
})
test('request end level follows the status', () => {
  for (const [status, level] of [[201, 'INFO '], [409, 'WARN '], [500, 'ERROR']]) {
    const ctx = fakeCtx(); const h = harness()
    h.Log.startRequest(ctx); ctx.response.response.statusCode = status
    ctx.response.response.emit('finish'); ctx.response.response.emit('close')
    assert.equal(h.lines.length, 2)
    assert.ok(h.last().line.includes(` ${level} `) && h.last().line.includes(`request.end method=POST path=/sell-logs status=${status} ms=`))
  }
})
test('a client that disconnects first is reported', () => {
  const ctx = fakeCtx(); const h = harness()
  h.Log.startRequest(ctx); ctx.response.response.emit('close')
  assert.match(h.last().line, / WARN .*request\.aborted/)
})
test('health checks are quiet unless they fail', () => {
  const ctx = fakeCtx(); ctx.request.url = () => '/health-check'; const h = harness()
  ctx.response.response.statusCode = 200
  h.Log.startRequest(ctx); ctx.response.response.emit('finish'); assert.equal(h.lines.length, 0)
  ctx.response.response.statusCode = 503
  h.Log.startRequest(ctx); ctx.response.response.emit('finish'); assert.equal(h.lines.length, 1)
})

let failed = 0
for (const entry of cases) {
  try { entry.run(); console.log('PASS ' + entry.name) }
  catch (error) { failed++; console.error('FAIL ' + entry.name, error) }
}
console.log(`${cases.length - failed}/${cases.length} tests passed`)
process.exitCode = failed ? 1 : 0
