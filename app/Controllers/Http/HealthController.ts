import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Database from '@ioc:Adonis/Lucid/Database'
import Log from 'App/Services/Log'

export default class HealthController {
  public async index({ response }: HttpContextContract) {
    try {
      // Fast check database connection
      await Database.rawQuery('SELECT 1')
      return response.ok({
        status: 'ok',
        online: true,
        db: 'connected',
        capabilities: { stableSaleBillNo: true, atomicPreOrderSale: true },
        timestamp: new Date().toISOString(),
      })
    } catch (error) {
      Log.error('health.database_down', error)
      return response.status(503).json({
        status: 'error',
        online: false,
        db: 'disconnected',
        message: error.message || 'Database query failed',
        timestamp: new Date().toISOString(),
      })
    }
  }
}
