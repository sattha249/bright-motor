import { randomBytes } from 'crypto'
import moment from 'moment'
import HttpContext from '@ioc:Adonis/Core/HttpContext'
import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'

/*
| One event per line, readable with `pm2 logs` and searchable with grep:
| <time> <LEVEL> [<request id>] user=<id>(<role>) <event> key=value ...
|
| INFO  = it worked           (stdout)
| WARN  = we refused it       (stderr)
| ERROR = something is broken (stderr, with stack)
|
| Log "it was saved" events only after the transaction commits.
*/
type Level = 'INFO' | 'WARN' | 'ERROR'
type Data = Record<string, any>

const SECRET_KEY = /pass(word|wd)?$|token|secret|authorization|cookie|api[_-]?key/i
const PLAIN_VALUE = /^[\w.:/@+\-\u0E00-\u0E7F]+$/
const MAX_STRING = 1000
const MAX_ROWS = 100
const MAX_VALUE = 4000
const QUIET_PATH = '/health-check' // every phone polls it every 20 seconds

const requestIds = new WeakMap<object, string>()

function clean(value: any, parents: any[] = []): any {
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...(+${value.length - MAX_STRING} chars)` : value
  }
  if (typeof value !== 'object' || value === null) return value
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length}]`
  if (parents.includes(value)) return '[Circular]'
  const path = [...parents, value]
  if (typeof value.toJSON === 'function') return clean(value.toJSON(), path)
  if (Array.isArray(value)) {
    const rows = value.slice(0, MAX_ROWS).map((row) => clean(row, path))
    return value.length > MAX_ROWS ? [...rows, `(+${value.length - MAX_ROWS} more)`] : rows
  }
  const result: Data = {}
  for (const key of Object.keys(value)) {
    result[key] = SECRET_KEY.test(key) ? '***' : clean(value[key], path)
  }
  return result
}

function format(value: any): string {
  if (typeof value === 'string') return PLAIN_VALUE.test(value) ? value : JSON.stringify(value)
  const text = String(typeof value === 'object' ? JSON.stringify(value) : value)
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}...(+${text.length - MAX_VALUE} chars)` : text
}

function requestId(ctx: HttpContextContract | null): string {
  if (!ctx) return '-'
  let id = requestIds.get(ctx)
  if (!id) {
    id = randomBytes(4).toString('hex')
    requestIds.set(ctx, id)
  }
  return id
}

function actor(ctx: HttpContextContract | null): string {
  try {
    const user: any = ctx?.auth?.user
    return user ? `${user.id}(${user.role})` : '-'
  } catch {
    return '-'
  }
}

function write(level: Level, event: string, data: Data = {}, ctx = HttpContext.get()) {
  // Logging must never break a sale.
  try {
    const time = moment().utcOffset('+07:00').format('YYYY-MM-DDTHH:mm:ss.SSSZ')
    const parts = [time, level.padEnd(5), `[${requestId(ctx)}]`, `user=${actor(ctx)}`, event]
    const fields = clean(data)
    for (const key of Object.keys(fields)) {
      if (fields[key] !== undefined) parts.push(`${key}=${format(fields[key])}`)
    }
    const line = parts.join(' ')
    if (level === 'INFO') console.log(line)
    else if (level === 'WARN') console.warn(line)
    else console.error(line)
  } catch (error) {
    console.error(`LOG FAILED event=${event}`)
  }
}

// Knex prefixes driver errors with the full query, bound values (password hashes) included.
function safeMessage(error: any): string {
  if (error?.sqlMessage) return error.sqlMessage
  const message = String(error?.message ?? error)
  return /^(select|insert|update|delete|alter|create|drop)\s/i.test(message) && message.includes(' - ')
    ? message.slice(message.lastIndexOf(' - ') + 3)
    : message
}

function describe(error: any, withStack: boolean): Data {
  return {
    message: safeMessage(error),
    code: error?.code,
    status: error?.status,
    stack: withStack && error?.stack
      ? error.stack.split('\n').filter((row) => /^\s+at /.test(row)).slice(0, 6).map((row) => row.trim()).join(' < ') || undefined
      : undefined,
  }
}

export default class Log {
  public static info(event: string, data?: Data) {
    write('INFO', event, data)
  }

  public static warn(event: string, data?: Data) {
    write('WARN', event, data)
  }

  public static error(event: string, error: any, data?: Data) {
    write('ERROR', event, { ...data, ...describe(error, true) })
  }

  /** For catch blocks: a refusal we threw ourselves is WARN, anything else is ERROR. */
  public static fail(event: string, error: any, data?: Data) {
    const refused = (error?.status >= 400 && error?.status < 500) ||
      (error?.constructor === Error && !(error as any).code && !(error as any).status)
    if (refused) write('WARN', event, { ...data, ...describe(error, false) })
    else this.error(event, error, data)
  }

  /** Edited columns of a Lucid model, before and after. Call it before save(). */
  public static changes(model: any): Data {
    const result: Data = {}
    for (const key of Object.keys(model.$dirty)) {
      result[key] = { from: model.$original[key], to: model.$dirty[key] }
    }
    return result
  }

  public static startRequest(ctx: HttpContextContract) {
    const startedAt = Date.now()
    const { request } = ctx
    const response = ctx.response.response
    const target = { method: request.method(), path: request.url() }
    const quiet = target.path === QUIET_PATH
    const query = request.qs()
    if (!quiet) {
      write('INFO', 'request.start', {
        ...target, query: Object.keys(query).length ? query : undefined, ip: request.ip(), agent: request.header('user-agent'),
      }, ctx)
    }
    let finished = false
    response.once('finish', () => {
      finished = true
      const status = response.statusCode
      if (quiet && status < 400) return
      const level = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO'
      write(level, 'request.end', { ...target, status, ms: Date.now() - startedAt }, ctx)
    })
    response.once('close', () => {
      if (!finished) write('WARN', 'request.aborted', { ...target, ms: Date.now() - startedAt }, ctx)
    })
  }
}
