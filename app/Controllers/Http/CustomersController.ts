import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Customer from 'App/Models/Customer'
import Log from 'App/Services/Log'
import { publicMessage } from 'App/Services/ErrorMessage'

export default class CustomersController {
  public async index({ request }: HttpContextContract) {
    const page = request.input('page', 1)
    const limit = request.input('limit', 10)
    const search = request.input('search', '')

    const query = Customer.query()

    if (search) {
      query.where((builder) => {
        builder
          .whereILike('name', `%${search}%`)
          .orWhereILike('email', `%${search}%`)
          .orWhereILike('customerNo', `%${search}%`)
      })
    }

    const result = await query.paginate(page, limit)
    Log.info('customer.list', { search, rows: result.length, total: result.total })
    return result
  }

  public async store({ request, response }: HttpContextContract) {
    const data = request.only([
      'customer_no', 'name', 'email', 'tel',
      'address', 'district', 'province', 'postCode', 'country'
    ])
    try {
      const customer = await Customer.create(data)
      Log.info('customer.created', { customerId: customer.id, customerNo: customer.customerNo, name: customer.name })
      return response.status(201).json(customer)
    } catch (error) {
      Log.fail('customer.create_failed', error)
      return response.status(400).json({ message: 'Unable to create customer', error: publicMessage(error) })
    }
  }

  public async show({ params }: HttpContextContract) {
    const customer = await Customer.findOrFail(params.id)
    Log.info('customer.viewed', { customerId: customer.id })
    return customer
  }

  public async update({ params, request }: HttpContextContract) {
    const customer = await Customer.findOrFail(params.id)
    const data = request.only([
      'customerNo', 'name', 'email', 'tel',
      'address', 'district', 'province', 'postCode', 'country'
    ])
    customer.merge(data)
    const changes = Log.changes(customer)
    await customer.save()
    Log.info('customer.updated', { customerId: customer.id, changes })
    return customer
  }

  public async destroy({ params }: HttpContextContract) {
    const customer = await Customer.findOrFail(params.id)
    await customer.delete()
    Log.info('customer.deleted', { customerId: customer.id, record: customer.serialize() })
    const result = { message: 'Deleted' }
    return result
  }
}
