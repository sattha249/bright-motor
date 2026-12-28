import Database from '@ioc:Adonis/Lucid/Database'
import moment from 'moment'

const TOP = 10
const MAX_DAYS = 366
const RESTOCK_WITHIN_DAYS = 14
const RESTOCK_RATE_DAYS = 30
const RESTOCK_CANDIDATES = 100 // only products that really sell

export type Period = { start: string; before: string; days: number }

/** Whole days, both ends included. Null when the dates cannot be used. */
export function parsePeriod(from: any, to: any, today: string = moment().format('YYYY-MM-DD')): Period | null {
  const start = moment(from, 'YYYY-MM-DD', true)
  const end = moment(to, 'YYYY-MM-DD', true)
  if (!start.isValid() || !end.isValid() || end.isBefore(start)) return null
  if (end.diff(start, 'days') + 1 > MAX_DAYS) return null
  const lastDay = moment.min(end, moment(today, 'YYYY-MM-DD'))
  return {
    start: start.format('YYYY-MM-DD 00:00:00'),
    before: end.clone().add(1, 'day').format('YYYY-MM-DD 00:00:00'),
    days: Math.max(1, lastDay.diff(start, 'days') + 1),
  }
}

/** The selling rate for restocking: a new month alone has too few days to judge by. */
export function recentPeriod(today: string = moment().format('YYYY-MM-DD')): Period {
  const start = moment(today, 'YYYY-MM-DD').subtract(RESTOCK_RATE_DAYS - 1, 'days').format('YYYY-MM-DD')
  return parsePeriod(start, today, today)!
}

export function topBy(rows: any[], key: string, limit: number = TOP): any[] {
  return rows.filter((row) => row[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, limit)
}

/** Good sellers whose warehouse stock runs out soon at the rate they sold over `days`. */
export function needRestock(products: any[], days: number): any[] {
  return topBy(products, 'quantity', RESTOCK_CANDIDATES)
    .map((row) => ({ ...row, days_left: Math.floor(row.warehouse_quantity / (row.quantity / days)) }))
    .filter((row) => row.days_left <= RESTOCK_WITHIN_DAYS)
    .sort((a, b) => a.days_left - b.days_left || b.quantity - a.quantity)
    .slice(0, TOP)
}

// Units kept by the customer, at the price after discount.
const QUANTITY = 'SUM(i.quantity - COALESCE(i.returned_quantity, 0))'
const AMOUNT = 'SUM((i.quantity - COALESCE(i.returned_quantity, 0)) * i.sold_price)'

function sales(period: Period) {
  return Database.from('sell_logs as s')
    .join('sell_log_items as i', 'i.sell_log_id', 's.id')
    .where('s.created_at', '>=', period.start)
    .where('s.created_at', '<', period.before)
}

/** SUM and COUNT arrive as strings from MySQL. */
function numbers(rows: any[], keys: string[]) {
  for (const row of rows) for (const key of keys) row[key] = Number(row[key] ?? 0)
  return rows
}

async function productSales(period: Period) {
  return numbers(await sales(period)
    .groupBy('i.product_id').select('i.product_id')
    .select(Database.raw(`${QUANTITY} as quantity`), Database.raw(`${AMOUNT} as amount`)), ['quantity', 'amount'])
}

export default class SalesInsights {
  /** Queries run one after another, so one click never takes more than one database connection. */
  public async get(period: Period) {
    const products = await productSales(period)
    const recent = recentPeriod()
    const isRecent = period.start === recent.start && period.before === recent.before
    const recentProducts = isRecent ? products : await productSales(recent)
    const customers = numbers(await sales(period)
      .groupBy('s.customer_id').select('s.customer_id')
      .select(Database.raw('COUNT(DISTINCT s.id) as bills'), Database.raw(`${AMOUNT} as amount`)), ['bills', 'amount'])
    const trucks = numbers(await sales(period)
      .groupBy('s.truck_id').select('s.truck_id')
      .select(Database.raw('MAX(s.truck_name) as truck_name'), Database.raw('COUNT(DISTINCT s.id) as bills'), Database.raw(`${AMOUNT} as amount`)), ['bills', 'amount'])

    // Names and stock are looked up only for rows that can appear on screen.
    const candidates = topBy(recentProducts, 'quantity', RESTOCK_CANDIDATES)
    const productIds = [...new Set([...candidates, ...topBy(products, 'quantity'), ...topBy(products, 'amount')].map((row) => row.product_id))]
    const productInfo = new Map((await Database.from('products').whereIn('id', productIds)
      .select('id', 'product_code', 'description', 'unit')).map((row) => [row.id, row]))
    const stock = new Map(numbers(await Database.from('warehouse_stocks').whereIn('product_id', productIds)
      .groupBy('product_id').select('product_id').sum('quantity as quantity'), ['quantity']).map((row) => [row.product_id, row.quantity]))
    const customerIds = [...topBy(customers, 'amount'), ...topBy(customers, 'bills')].map((row) => row.customer_id)
    const customerInfo = new Map((await Database.from('customers').whereIn('id', customerIds)
      .select('id', 'customer_no', 'name')).map((row) => [row.id, row]))
    const plates = new Map((await Database.from('trucks').select('id', 'plate_number')).map((row) => [row.id, row.plate_number]))

    const product = (row: any) => {
      const info = productInfo.get(row.product_id)
      return {
        ...row, product_code: info?.product_code, name: info?.description, unit: info?.unit,
        warehouse_quantity: stock.get(row.product_id) ?? 0,
      }
    }
    const customer = (row: any) => {
      const info = customerInfo.get(row.customer_id)
      return { ...row, customer_no: info?.customer_no, name: info?.name }
    }
    return {
      products_by_amount: topBy(products, 'amount').map(product),
      products_by_quantity: topBy(products, 'quantity').map(product),
      customers_by_amount: topBy(customers, 'amount').map(customer),
      customers_by_bills: topBy(customers, 'bills').map(customer),
      restock: needRestock(candidates.map(product), recent.days),
      trucks: topBy(trucks, 'amount', trucks.length).map((row) => ({
        ...row, plate_number: row.truck_id ? plates.get(row.truck_id) : 'โกดัง',
      })),
    }
  }
}
