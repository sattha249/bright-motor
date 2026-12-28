// What clients may read from an error. No Adonis boot, no database.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const ts = require('typescript')
const cases = []
const test = (name, run) => cases.push({ name, run })

function load(file, requires = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../../app', file), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', outputText)(module, module.exports, (name) => requires[name])
  return module.exports
}
const messages = load('Services/ErrorMessage.ts')
const { publicMessage, isRefusal } = messages
const GENERIC = 'เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่อีกครั้ง'
const INSERT = "insert into `users` (`password`, `username`) values ('$scrypt$abc', 'somchai') - "
const dbError = (code, sqlMessage) => Object.assign(new Error(INSERT + sqlMessage), { code, sqlMessage })

test('our own messages reach the client unchanged', () => {
  const error = new Error('สินค้า ID 1 มีไม่พอในคลัง (เหลือ 3)')
  assert.equal(publicMessage(error), error.message)
  assert.ok(isRefusal(error))
})
test('a 4xx exception keeps its message', () => {
  assert.equal(publicMessage(Object.assign(new Error('E_ROW_NOT_FOUND: Row not found'), { status: 404, code: 'E_ROW_NOT_FOUND' })), 'E_ROW_NOT_FOUND: Row not found')
})
test('a duplicate says which field, without the SQL', () => {
  assert.equal(publicMessage(dbError('ER_DUP_ENTRY', "Duplicate entry 'somchai' for key 'users.users_username_unique'")), 'ชื่อผู้ใช้นี้มีอยู่ในระบบแล้ว')
  assert.equal(publicMessage(dbError('ER_DUP_ENTRY', "Duplicate entry '1' for key 'users_tel_unique'")), 'เบอร์โทรนี้มีอยู่ในระบบแล้ว')
  assert.equal(publicMessage(dbError('ER_DUP_ENTRY', "Duplicate entry '1' for key 'other'")), 'ข้อมูลนี้มีอยู่ในระบบแล้ว')
})
test('other database errors become a general message', () => {
  assert.equal(publicMessage(dbError('ER_NO_REFERENCED_ROW_2', 'Cannot add or update a child row')), GENERIC)
  assert.equal(publicMessage(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), { code: 'ECONNREFUSED' })), GENERIC)
})
test('SQL text is hidden even when the error carries no code', () => {
  assert.equal(publicMessage(new Error(INSERT + 'connection is in closed state')), GENERIC)
  assert.equal(publicMessage(new Error('Undefined binding(s) detected when compiling SELECT. query: select * from `users`')), GENERIC)
})
test('programming errors and non-errors become a general message', () => {
  assert.equal(publicMessage(new TypeError("Cannot read property 'id' of undefined")), GENERIC)
  assert.equal(publicMessage(undefined), GENERIC)
})

function handler() {
  const sent = []
  class Base { constructor() {} async handle(error) { sent.push({ status: error.status || 500, message: error.message, stack: error.stack }) } }
  const Handler = load('Exceptions/Handler.ts', {
    '@ioc:Adonis/Core/Logger': { default: {} }, '@ioc:Adonis/Core/HttpExceptionHandler': { __esModule: true, default: Base },
    'App/Services/Log': { default: {} }, 'App/Services/ErrorMessage': messages,
  }).default
  return { handle: (error) => new Handler().handle(error, {}), sent }
}
test('uncaught database errors answer 500 without SQL or hash', async () => {
  const h = handler()
  await h.handle(dbError('ER_DUP_ENTRY', "Duplicate entry 'a' for key 'users.users_email_unique'"))
  assert.equal(h.sent[0].status, 500)
  assert.equal(h.sent[0].message, 'อีเมลนี้มีอยู่ในระบบแล้ว')
  assert.ok(!/insert|scrypt/.test(h.sent[0].message + h.sent[0].stack))
})
test('uncaught 4xx errors are passed on untouched', async () => {
  const h = handler()
  await h.handle(Object.assign(new Error('Row not found'), { status: 404 }))
  assert.deepEqual([h.sent[0].status, h.sent[0].message], [404, 'Row not found'])
})

test('no controller sends a raw error message', () => {
  const dir = path.join(__dirname, '../../app/Controllers/Http')
  for (const file of fs.readdirSync(dir)) {
    fs.readFileSync(path.join(dir, file), 'utf8').split('\n').forEach((line, i) => {
      if (/(error|err)\.(message|sqlMessage|stack)/.test(line) && !/SaleError/.test(line)) assert.fail(`${file}:${i + 1}`)
    })
  }
})

;(async () => {
  let passed = 0
  for (const { name, run } of cases) {
    try { await run(); passed++ } catch (error) { console.error('FAIL', name, String(error.message).split('\n')[0]) }
  }
  console.log(`${passed}/${cases.length} tests passed`)
  process.exitCode = passed === cases.length ? 0 : 1
})()
