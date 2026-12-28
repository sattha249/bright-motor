/*
|--------------------------------------------------------------------------
| Http Exception Handler
|--------------------------------------------------------------------------
|
| AdonisJs will forward all exceptions occurred during an HTTP request to
| the following class. You can learn more about exception handling by
| reading docs.
|
| The exception handler extends a base `HttpExceptionHandler` which is not
| mandatory, however it can do lot of heavy lifting to handle the errors
| properly.
|
*/

import Logger from '@ioc:Adonis/Core/Logger'
import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import HttpExceptionHandler from '@ioc:Adonis/Core/HttpExceptionHandler'
import Log from 'App/Services/Log'
import { publicMessage } from 'App/Services/ErrorMessage'

export default class ExceptionHandler extends HttpExceptionHandler {
  constructor () {
    super(Logger)
  }

  /** Every error no controller caught ends up here. */
  public report (error: any) {
    const status = error.status || 500
    if (status >= 500) Log.error('request.exception', error)
    else Log.warn('request.rejected', { status, code: error.code, message: error.message })
  }

  /** report() has already logged the real error, so a 500 only tells the client what it may see. */
  public async handle (error: any, ctx: HttpContextContract) {
    const status = error.status || 500
    if (status < 500 || process.env.NODE_ENV === 'development') return super.handle(error, ctx)
    return super.handle(Object.assign(new Error(publicMessage(error)), { status }), ctx)
  }
}
