// Runs the production PreOrdersController against in-memory tables. No Adonis boot, no database.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')
const cases = []
const test = (name, run) => cases.push({ name, run })

const COLUMNS = { product_id: 'productId', truck_id: 'truckId', pre_order_id: 'preOrderId' }

function harness({ warehouse = [], truck = [], items, status = 'Pending' }) {
  let state = {
    warehouse: warehouse.map((r, i) => ({ id: i + 1, ...r })),
    truck: truck.map((r, i) => ({ id: i + 1, truckId: 7, ...r })),
    products: [{ id: 1, productCode: 'A1', description: 'ผ้าเบรก' }, { id: 2, productCode: 'B2', description: 'หัวเทียน' }],
    items: items.map((r, i) => ({ id: i + 1, preOrderId: 1, ...r })),
    preorders: [{ id: 1, billNo: 'BMT-1-7-42', truckId: 7, customerId: 42, status }],
  }
  const logs = []
  function model(table) {
    return {
      query({ client }) {
        const conditions = []
        const matches = () => client.state[table].filter((r) => conditions.every(([k, v]) => r[k] == v))
        const wrap = (data) => data && Object.assign(Object.create({
          useTransaction() {},
          async load() { this.items = client.state.items.filter((r) => r.preOrderId === data.id) },
          async save() { Object.assign(data, this) },
          async delete() { client.state[table] = client.state[table].filter((r) => r.id !== data.id) },
        }), data)
        return {
          where(key, value) { conditions.push([COLUMNS[key] || key, value]); return this },
          andWhere(key, value) { return this.where(key, value) },
          forUpdate() { return this },
          async first() { return wrap(matches()[0]) || null },
          async firstOrFail() { return wrap(matches()[0]) },
          async delete() { const gone = matches(); client.state[table] = client.state[table].filter((r) => !gone.includes(r)) },
          then(resolve) { resolve(matches().map((r) => ({ ...r }))) },
        }
      },
      async create(data, options) {
        assert.ok(options && options.client, `${table}.create must run inside the transaction`)
        options.client.state[table].push({ id: 1000 + options.client.state[table].length, ...data })
      },
    }
  }
  const record = (level) => (event, data) => logs.push({ level, event, ...data })
  const mocks = {
    '@ioc:Adonis/Lucid/Database': {
      async transaction() {
        const trx = { state: JSON.parse(JSON.stringify(state)) }
        return Object.assign(trx, { async commit() { state = trx.state }, async rollback() {} })
      },
    },
    'App/Services/Log': {
      info: record('INFO'), warn: record('WARN'), changes: () => ({}),
      fail: (event, error) => logs.push({ level: 'WARN', event, message: error.message }),
    },
    'App/Services/ErrorMessage': { publicMessage: (error) => error.message },
    'App/Models/PreOrder': model('preorders'), 'App/Models/PreOrderItem': model('items'),
    'App/Models/Product': model('products'), 'App/Models/WarehouseStock': model('warehouse'), 'App/Models/TruckStock': model('truck'),
  }
  const source = fs.readFileSync(path.join(__dirname, '../../app/Controllers/Http/PreOrdersController.ts'), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } })
  const module = { exports: {} }
  vm.runInNewContext(compiled.outputText, { module, exports: module.exports, Date,
    require: (name) => { assert.ok(mocks[name], name); return mocks[name] } })
  const reply = (status) => (body) => ({ status, body: JSON.parse(JSON.stringify(body)) })
  const call = (method, body) => new module.exports.default()[method]({
    params: { id: 1 }, auth: { user: { id: 3 } }, request: { all: () => body },
    response: { ok: reply(200), json: reply(200), badRequest: reply(400), status: (code) => ({ json: reply(code) }) },
  })
  return {
    call, logs, get state() { return state },
    warehouse: (productId) => state.warehouse.filter((r) => r.productId === productId).map((r) => r.quantity),
    truck: (productId) => state.truck.filter((r) => r.productId === productId).map((r) => r.quantity),
  }
}
const edited = (items) => ({ truckId: 7, customerId: 42, isCredit: null, totalPrice: 1, totalDiscount: 0, totalSoldPrice: 1, items })

test('cancel returns stock when the pre-order had taken the last warehouse unit', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 5 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('cancel')).status, 200)
  assert.deepEqual(h.warehouse(2), [3])
  assert.deepEqual(h.truck(2), [2])
  assert.equal(h.state.warehouse[0].updatedBy, 3)
  const change = h.logs.find((l) => l.event === 'stock.changed' && l.place === 'warehouse')
  assert.deepEqual([change.before, change.after], [0, 3])
  assert.ok(!h.logs.some((l) => l.event === 'stock.mismatch'))
})
test('cancel adds to an existing warehouse row instead of creating another', async () => {
  const h = harness({ warehouse: [{ productId: 2, quantity: 4 }], truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] })
  await h.call('cancel')
  assert.deepEqual(h.warehouse(2), [7])
  assert.deepEqual(h.truck(2), [])
})
test('cancel returns every unit when the same product is on two lines', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 5 }], items: [{ productId: 2, quantity: 3 }, { productId: 2, quantity: 2 }] })
  await h.call('cancel')
  assert.deepEqual(h.warehouse(2), [5])
})
test('a pre-order that is no longer pending returns nothing', async () => {
  const h = harness({ status: 'Completed', truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('cancel')).status, 400)
  assert.deepEqual(h.warehouse(2), [])
})
test('removing a product from a pre-order returns its stock', async () => {
  const h = harness({ warehouse: [{ productId: 1, quantity: 9 }], truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('update', edited([{ productId: 1, quantity: 4 }]))).status, 200)
  assert.deepEqual(h.warehouse(2), [3])
  assert.deepEqual(h.truck(2), [])
  assert.deepEqual(h.warehouse(1), [5])
})
test('editing a pre-order that holds the last units works', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('update', edited([{ productId: 2, quantity: 1 }]))).status, 200)
  assert.deepEqual(h.warehouse(2), [2])
  assert.deepEqual(h.truck(2), [1])
})
test('asking for more than exists still fails and changes nothing', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] })
  const result = await h.call('update', edited([{ productId: 2, quantity: 4 }]))
  assert.equal(result.status, 500)
  assert.match(result.body.message, /เหลือ 3/)
  assert.deepEqual(h.warehouse(2), [])
  assert.deepEqual(h.truck(2), [3])
})
test('cancel returns only what is still on the truck', async () => {
  const h = harness({ warehouse: [{ productId: 2, quantity: 4 }], truck: [{ productId: 2, quantity: 1 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('cancel')).status, 200)
  assert.deepEqual(h.warehouse(2), [5])
  assert.deepEqual(h.truck(2), [])
  const problem = h.logs.find((l) => l.event === 'stock.mismatch')
  assert.deepEqual([problem.expected, problem.returned], [3, 1])
})
test('cancel returns nothing when the truck has none left', async () => {
  const h = harness({ items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('cancel')).status, 200)
  assert.equal(h.state.preorders[0].status, 'Cancelled')
  assert.deepEqual(h.warehouse(2), [])
  assert.deepEqual(h.truck(2), [])
})
test('two lines of one product share what is left on the truck', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 4 }], items: [{ productId: 2, quantity: 3 }, { productId: 2, quantity: 2 }] })
  await h.call('cancel')
  assert.deepEqual(h.warehouse(2), [4])
  assert.deepEqual(h.truck(2), [])
})
test('removing a product returns only what is still on the truck', async () => {
  const h = harness({ warehouse: [{ productId: 1, quantity: 9 }], truck: [{ productId: 2, quantity: 1 }], items: [{ productId: 2, quantity: 3 }] })
  assert.equal((await h.call('update', edited([{ productId: 1, quantity: 4 }]))).status, 200)
  assert.deepEqual(h.warehouse(2), [1])
  assert.deepEqual(h.truck(2), [])
})
test('an edit cannot reserve units that were already sold', async () => {
  const h = harness({ truck: [{ productId: 2, quantity: 1 }], items: [{ productId: 2, quantity: 3 }] })
  const result = await h.call('update', edited([{ productId: 2, quantity: 3 }]))
  assert.equal(result.status, 500)
  assert.match(result.body.message, /เหลือ 1/)
  assert.deepEqual(h.truck(2), [1])
})
test('the client is told what could not be returned', async () => {
  const short = { product_id: 2, product_code: 'B2', product_name: 'หัวเทียน', expected: 3, returned: 1 }
  const cancelled = harness({ truck: [{ productId: 2, quantity: 1 }], items: [{ productId: 2, quantity: 3 }] })
  assert.deepEqual((await cancelled.call('cancel')).body.stock_shortages, [short])
  const updated = harness({ warehouse: [{ productId: 1, quantity: 9 }], truck: [{ productId: 2, quantity: 1 }], items: [{ productId: 2, quantity: 3 }] })
  assert.deepEqual((await updated.call('update', edited([{ productId: 1, quantity: 4 }]))).body.stock_shortages, [short])
})
test('a complete return reports no shortages', async () => {
  const stock = { truck: [{ productId: 2, quantity: 3 }], items: [{ productId: 2, quantity: 3 }] }
  assert.deepEqual((await harness(stock).call('cancel')).body.stock_shortages, [])
  assert.deepEqual((await harness(stock).call('update', edited([{ productId: 2, quantity: 1 }]))).body.stock_shortages, [])
})

;(async () => {
  let passed = 0
  for (const { name, run } of cases) {
    try { await run(); passed++ } catch (error) { console.error('FAIL', name, String(error.message).split('\n')[0]) }
  }
  console.log(`${passed}/${cases.length} tests passed`)
  process.exitCode = passed === cases.length ? 0 : 1
})()
