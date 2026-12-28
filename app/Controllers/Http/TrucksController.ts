import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Truck from 'App/Models/Truck'
import TruckStock from 'App/Models/TruckStock'
import Log from 'App/Services/Log'

export default class TrucksController {
  public async index({ request }: HttpContextContract) {
    const page = request.input('page', 1)
    const limit = request.input('perPage', 100)
    const search = request.input('search')

    const query = Truck.query().preload('user')

    if (search) {
      query.where((q) => {
        q.where('plate_number', 'like', `%${search}%`)
          .orWhere('plate_province', 'like', `%${search}%`)
          .orWhere('model', 'like', `%${search}%`)
      })
    }

    const result = await query.paginate(page, limit)
    Log.info('truck.list', { search, rows: result.length, total: result.total })
    return result
  }
  public async store({ request }: HttpContextContract) {
    const data = request.only(['plateNumber', 'userId', 'plateProvince', 'model', 'loadCapacity'])
    let existTruck = await Truck.query().where('plateNumber', data.plateNumber).first()
    if (existTruck) {
      const errorResult = { success: false, message: 'มีทะเบียนรถนี้ในระบบแล้ว' }
      Log.warn('truck.create_denied', { reason: 'duplicate_plate', plateNumber: data.plateNumber, existingTruckId: existTruck.id })
      return errorResult
    }
    const result = await Truck.create(data)
    Log.info('truck.created', { truckId: result.id, plateNumber: result.plateNumber, driverId: result.userId })
    return result
  }

  public async show({ params }: HttpContextContract) {
    const result = await Truck.query().where('id', params.id).preload('user').firstOrFail()
    Log.info('truck.viewed', { truckId: result.id })
    return result
  }

  public async update({ params, request }: HttpContextContract) {
    const truck = await Truck.findOrFail(params.id)
    const data = request.only(['plateNumber', 'userId', 'plateProvince', 'model', 'loadCapacity'])
    truck.merge(data)
    const changes = Log.changes(truck)
    await truck.save()
    Log.info('truck.updated', { truckId: truck.id, changes })
    return truck
  }

  public async destroy({ params }: HttpContextContract) {
    const truck = await Truck.findOrFail(params.id)
    await truck.delete()
    Log.info('truck.deleted', { truckId: truck.id, record: truck.serialize() })
    const result = { message: 'Deleted' }
    return result
  }

  public async stocks({ params, request }: HttpContextContract) {
    const { page = 1, perPage = 10, search = '' } = request.qs()

    const query = TruckStock.query()
      .where('truck_id', params.id)
      .preload('product')

    if (search) {
      query.whereHas('product', (builder) => {
        builder.whereILike('category', `%${search}%`)
          .orWhereILike('description', `%${search}%`)
          .orWhereILike('brand', `%${search}%`)
          .orWhereILike('product_code', `%${search}%`)
          .orWhereILike('model', `%${search}%`)
      })
    }

    const result = await query.paginate(page, perPage)
    Log.info('truck.stocks', { truckId: params.id, search, rows: result.length, total: result.total })
    return result
  }
}
