import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Log from 'App/Services/Log'

/** Logs what a signed-in user asked us to change. Start and end lines come from start/kernel.ts. */
export default class RequestLogger {
  public async handle({ request }: HttpContextContract, next: () => Promise<void>) {
    const body = request.body()
    if (request.method() !== 'GET' && Object.keys(body).length) Log.info('request.body', { body })
    await next()
  }
}
