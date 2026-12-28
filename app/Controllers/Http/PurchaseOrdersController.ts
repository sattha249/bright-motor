// app/Controllers/Http/PurchaseOrdersController.ts
import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import { DateTime } from 'luxon'
import Database from '@ioc:Adonis/Lucid/Database'
import PurchaseOrder from 'App/Models/PurchaseOrder'
import WarehouseStock from 'App/Models/WarehouseStock' // สมมติว่าคุณมี Model นี้
import Log from 'App/Services/Log'
import { publicMessage } from 'App/Services/ErrorMessage'

export default class PurchaseOrdersController {

  // GET /purchase-orders
  public async index({ request, auth }: HttpContextContract) {
    const page = request.input('page', 1)
    const perPage = request.input('perPage', 10)
    const user = auth.user!

    let query = PurchaseOrder.query()
      .preload('creator')
      .preload('approver')
      .preload('items', (itemsQuery) => {
        itemsQuery.preload('product')
      })
      .orderBy('created_at', 'desc')

    if (user.role !== 'admin') {
      query = query.where('user_id', user.id)
    }

    // *** เพิ่ม .paginate() ***
    const result = await query.paginate(page, perPage)
    Log.info('purchase.list', { rows: result.length, total: result.total })
    return result
  }

  // POST /purchase-orders
  public async store({ request, auth, response }: HttpContextContract) {
    const { supplier_name, notes, items } = request.only(['supplier_name', 'notes', 'items'])
    const user = auth.user!

    // ใช้ Transaction เพื่อความปลอดภัย
    const trx = await Database.transaction()
    try {
      // 1. สร้าง PO หลัก
      const po = new PurchaseOrder().useTransaction(trx)
      po.fill({
        supplier_name,
        notes,
        userId: user.id,
        status: 'Pending',
      })
      await po.save()

      // 2. สร้างรายการ PO Items
      await po.related('items').createMany(items, trx) // items ต้องมี { product_id, quantity, cost_price }
      
      await trx.commit()
      const result = await po.load('items')
      Log.info('purchase.created', { purchaseId: po.id, supplier: supplier_name, items })
      return result

    } catch (error) {
      await trx.rollback()
      Log.fail('purchase.create_failed', error, { supplier: supplier_name })
      return response.status(500).send({ message: 'Error creating PO', error: publicMessage(error) })
    }
  }

  // GET /purchase-orders/:id
  public async show({ params }: HttpContextContract) {
    const result = await PurchaseOrder.query()
      .where('id', params.id)
      .preload('creator')
      .preload('approver')
      .preload('items', (itemsQuery) => itemsQuery.preload('product'))
      .firstOrFail()
    Log.info('purchase.viewed', { purchaseId: result.id, status: result.status })
    return result
  }

  // PUT /purchase-orders/:id (สำหรับแก้ไข)
  public async update({ params, request, response, auth }: HttpContextContract) {
    const po = await PurchaseOrder.findOrFail(params.id)

    // ตรวจสอบสิทธิ์ (Admin หรือ เจ้าของ PO ที่ยังไม่อนุมัติ)
    if (auth.user!.role !== 'admin' && auth.user!.id !== po.userId) {
      Log.warn('purchase.update_denied', { purchaseId: po.id, ownerId: po.userId })
      return response.forbidden({ message: 'You cannot edit this PO' })
    }
    if (po.status !== 'Pending') {
      Log.warn('purchase.update_denied', { purchaseId: po.id, status: po.status })
      return response.badRequest({ message: 'Cannot edit an approved or cancelled PO' })
    }

    const { supplier_name, notes, items } = request.only(['supplier_name', 'notes', 'items'])

    const trx = await Database.transaction()
    try {
      po.useTransaction(trx)
      po.merge({ supplier_name, notes })
      const changes = Log.changes(po)
      await po.save()

      // ลบรายการเก่าและสร้างใหม่ (วิธีที่ง่ายที่สุด)
      await po.related('items').query().delete()
      await po.related('items').createMany(items, trx)

      await trx.commit()
      const result = await po.load('items')
      Log.info('purchase.updated', { purchaseId: po.id, changes, items })
      return result

    } catch (error) {
      await trx.rollback()
      Log.fail('purchase.update_failed', error, { purchaseId: po.id })
      return response.status(500).send({ message: 'Error updating PO', error: publicMessage(error) })
    }
  }

  // PATCH /purchase-orders/:id/approve (สำหรับ Admin)
 public async approve({ params, response, auth }: HttpContextContract) {
    if (auth.user!.role !== 'admin') {
      Log.warn('purchase.approve_denied', { purchaseId: params.id, reason: 'not_admin' })
      return response.forbidden({ message: 'Only admins can approve POs' })
    }

    const po = await PurchaseOrder.findOrFail(params.id)
    if (po.status !== 'Pending') {
      Log.warn('purchase.approve_denied', { purchaseId: po.id, status: po.status })
      return response.badRequest({ message: 'PO has already been processed' })
    }

    await po.load('items')

    const stockChanges: any[] = [] // logged after commit
    const trx = await Database.transaction()
    try {
      po.useTransaction(trx)
      po.status = 'Approved'
      po.approvedBy = auth.user!.id
      po.approvedAt = DateTime.now()
      await po.save()


      for (const item of po.items) {

        let stock = await WarehouseStock.query({ client: trx })
          .where('productId', item.productId) 
          .first()
        const before = Number(stock?.quantity ?? 0)

        if (stock) {
          // ถ้ามี stock เดิม
          stock.quantity += item.quantity
          stock.updatedBy = auth.user!.id
          await stock.save()
        } else {
          stock = await WarehouseStock.create({
            productId: item.productId,
            quantity: item.quantity,
            updatedBy: auth.user!.id,
          }, { client: trx })
        }
        stockChanges.push({ productId: item.productId, before, after: stock.quantity })
      }

      await trx.commit()
      const result = { message: 'Purchase Order approved and stock updated!', po }
      Log.info('purchase.approved', { purchaseId: po.id, items: po.items.length })
      for (const change of stockChanges) Log.info('stock.changed', { reason: 'purchase_approve', place: 'warehouse', purchaseId: po.id, ...change })
      return response.ok(result)

    } catch (error) {
      await trx.rollback()
      Log.fail('purchase.approve_failed', error, { purchaseId: po.id })
      return response.status(500).send({ message: 'Error approving PO', error: publicMessage(error) })
    }
  }

  // DELETE /purchase-orders/:id (สำหรับยกเลิก)
  public async destroy({ params, response, auth }: HttpContextContract) {
    const po = await PurchaseOrder.findOrFail(params.id)
    
    if (auth.user!.role !== 'admin' && auth.user!.id !== po.userId) {
      Log.warn('purchase.cancel_denied', { purchaseId: po.id, ownerId: po.userId })
      return response.forbidden({ message: 'You cannot cancel this PO' })
    }
    
    const before = po.status
    po.status = 'Cancelled'
    await po.save()
    Log.info('purchase.cancelled', { purchaseId: po.id, before, after: po.status })
    
    const result = { message: 'Purchase Order has been cancelled' }
    return response.ok(result)
  }
}