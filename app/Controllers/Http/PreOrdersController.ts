import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Database, { TransactionClientContract } from '@ioc:Adonis/Lucid/Database'
import PreOrder from 'App/Models/PreOrder'
import Product from 'App/Models/Product'
import WarehouseStock from 'App/Models/WarehouseStock'
import PreOrderItem from 'App/Models/PreOrderItem'
import TruckStock from 'App/Models/TruckStock' // คุณต้องมี Model นี้สำหรับสต็อกบนรถ
import Log from 'App/Services/Log'
import { publicMessage } from 'App/Services/ErrorMessage'

/**
 * Moves a pre-order item from the truck back to the warehouse. The truck may already have sold
 * some of it, so only what is really left goes back.
 */
async function returnToWarehouse(trx: TransactionClientContract, truckId: number, item: PreOrderItem, userId: number) {
  const { productId } = item
  // Locked so a sale at the same moment cannot take the units we are returning.
  const truckStock = await TruckStock.query({ client: trx })
    .where('truck_id', truckId).andWhere('product_id', productId).forUpdate().first()
  const onTruck = Number(truckStock?.quantity ?? 0)
  const returned = Math.max(0, Math.min(onTruck, item.quantity))
  const problem = returned < item.quantity
    ? { place: 'truck', truckId, productId, available: onTruck, expected: item.quantity, returned }
    : null
  if (!truckStock || returned === 0) return { changes: [], problem }

  truckStock.quantity = onTruck - returned
  if (truckStock.quantity <= 0) await truckStock.delete()
  else await truckStock.save()

  const warehouseStock = await WarehouseStock.query({ client: trx }).where('product_id', productId).first()
  const inWarehouse = Number(warehouseStock?.quantity ?? 0)
  if (warehouseStock) {
    warehouseStock.quantity = inWarehouse + returned
    await warehouseStock.save()
  } else {
    // The row is deleted when stock reaches 0, so create it again.
    await WarehouseStock.create({ productId, quantity: returned, updatedBy: userId }, { client: trx })
  }
  return {
    changes: [
      { place: 'truck', truckId, productId, before: onTruck, after: onTruck - returned },
      { place: 'warehouse', productId, before: inWarehouse, after: inWarehouse + returned },
    ],
    problem,
  }
}

/** For the client: what the user must be told did not go back to the warehouse. */
async function describeShortages(trx: TransactionClientContract, problems: any[]) {
  const shortages: any[] = []
  for (const { productId, expected, returned } of problems) {
    const product = await Product.query({ client: trx }).where('id', productId).first()
    shortages.push({
      product_id: productId, product_code: product?.productCode, product_name: product?.description, expected, returned,
    })
  }
  return shortages
}

export default class PreOrdersController {

  // GET /pre-orders (List Dashboard)
  public async index({ request }: HttpContextContract) {
    const page = request.input('page', 1)
    const limit = request.input('limit', 10)
    const status = request.input('status') // Filter status
    const search = request.input('search') // ค้นหาด้วยเลขบิล หรือ ชื่อลูกค้า
    const query = PreOrder.query()
      .preload('truck')
      .preload('customer')
      .preload('user')
      .orderBy('created_at', 'desc')

    if (status) {
      query.where('status', status)
    }
    if (request.input('truckId')) {
      query.where('truck_id', request.input('truckId'))
    }
    if (search) {
      //preorder.bill no , customer.name and truck.plate_number
      query.where((q) => {
        q.where('bill_no', 'like', `%${search}%`)
          .orWhereHas('customer', (customerQuery) => {
            customerQuery.where('name', 'like', `%${search}%`)
          })
          .orWhereHas('truck', (truckQuery) => {
            truckQuery.where('plate_number', 'like', `%${search}%`)
          })
      })

    }
    const result = await query.paginate(page, limit)
    Log.info('preorder.list', { status, truckId: request.input('truckId'), search, rows: result.length, total: result.total })
    return result
  }

  // GET /pre-orders/:id (Detail)
  public async show({ params }: HttpContextContract) {
    const result = await PreOrder.query()
      .where('id', params.id)
      .preload('items', (q) => q.preload('product'))
      .preload('truck')
      .preload('customer')
      .firstOrFail()
    Log.info('preorder.viewed', { preOrderId: result.id, billNo: result.billNo, status: result.status })
    return result
  }

  // POST /pre-orders (Create & Transfer Stock)
  public async store({ request, auth, response }: HttpContextContract) {
    const data = request.all()
    // data structure same as sell-logs: truckId, customerId, items[], ...

    const stockChanges: any[] = [] // logged after commit
    const trx = await Database.transaction()

    try {
      // 1. Create PreOrder Header
      const preOrder = new PreOrder()
      preOrder.fill({
        billNo: `BMT-${Date.now()}-${data.truckId}-${data.customerId}`, // Gen เลขบิลตามสูตรคุณ
        truckId: data.truckId,
        customerId: data.customerId,
        userId: auth.user!.id,
        status: 'Pending', // รอรถ Sync
        totalPrice: data.totalPrice, // คำนวณยอดมาจาก front หรือคำนวณใหม่ที่นี่
        totalDiscount: data.totalDiscount,
        totalSoldPrice: data.totalSoldPrice,
        isCredit: data.isCredit
      })

      preOrder.useTransaction(trx)
      await preOrder.save()

      // 2. Process Items & Move Stock
      for (const item of data.items) {
        //   // 2.1 Create Item
        await preOrder.related('items').create({
          productId: item.productId,
          quantity: item.quantity,
          price: item.price,
          discount: item.discount,
          soldPrice: item.soldPrice,
          isPaid: item.isPaid
        }, { client: trx })

        //   // 2.2 DEDUCT from Warehouse (ตัดจากโกดัง)
        const warehouseStock = await WarehouseStock.query({ client: trx })
          .where('product_id', item.productId)
          .first()

        if (!warehouseStock || warehouseStock.quantity < item.quantity) {
          throw new Error(`สินค้า ${item.description || ('ID ' + item.productId)} มีไม่พอในคลัง (เหลือ ${warehouseStock?.quantity || 0})`)
        }
        stockChanges.push({ place: 'warehouse', productId: item.productId, before: warehouseStock.quantity, after: warehouseStock.quantity - item.quantity })
        warehouseStock.quantity -= item.quantity
        if (warehouseStock.quantity <= 0) {
          await warehouseStock.delete()
        } else {
          await warehouseStock.save()
        }

        // 2.3 ADD to Truck (เพิ่มเข้ามารถ)
        // ต้องเช็คว่ารถคันนี้มีสินค้านี้หรือยัง ถ้าไม่มีสร้างใหม่ ถ้ามีบวกเพิ่ม
        let truckStock = await TruckStock.query({ client: trx })
          .where('truck_id', data.truckId)
          .andWhere('product_id', item.productId)
          .first()
        const truckBefore = Number(truckStock?.quantity ?? 0)

        if (truckStock) {
          truckStock.quantity += item.quantity
          await truckStock.save()
        } else {
          await TruckStock.create({
            truckId: data.truckId,
            productId: item.productId,
            quantity: item.quantity
          }, { client: trx })
        }
        stockChanges.push({ place: 'truck', truckId: data.truckId, productId: item.productId, before: truckBefore, after: truckStock?.quantity ?? item.quantity })
      }

      await trx.commit()
      Log.info('preorder.created', {
        preOrderId: preOrder.id, billNo: preOrder.billNo, truckId: preOrder.truckId, customerId: preOrder.customerId,
        totalSoldPrice: preOrder.totalSoldPrice, isCredit: preOrder.isCredit, items: data.items.length,
      })
      for (const change of stockChanges) Log.info('stock.changed', { reason: 'preorder_create', preOrderId: preOrder.id, ...change })
      return response.created(preOrder)

    } catch (error) {
      await trx.rollback()
      Log.fail('preorder.create_failed', error, { truckId: data.truckId, customerId: data.customerId })
      return response.badRequest({ message: publicMessage(error) })
    }
  }

  // POST /pre-orders/:id/cancel (Cancel & Reverse Stock)
  public async cancel({ params, auth, response }: HttpContextContract) {
    const stockChanges: any[] = [] // logged after commit
    const stockProblems: any[] = []
    const trx = await Database.transaction()
    try {
      const preOrder = await PreOrder.query({ client: trx })
        .where('id', params.id).forUpdate().firstOrFail()
      if (preOrder.status !== 'Pending') {
        throw new Error('ยกเลิกได้เฉพาะรายการที่ยังไม่ Sync/Completed เท่านั้น')
      }
      await preOrder.load('items')
      // 1. Update Status
      preOrder.useTransaction(trx)
      preOrder.status = 'Cancelled'
      await preOrder.save()

      // 2. Reverse Stock (Truck -> Warehouse)
      for (const item of preOrder.items) {
        const { changes, problem } = await returnToWarehouse(trx, preOrder.truckId, item, auth.user!.id)
        stockChanges.push(...changes)
        if (problem) stockProblems.push(problem)
      }

      const shortages = await describeShortages(trx, stockProblems)
      await trx.commit()
      const result = { message: 'ยกเลิกใบงานและดึงของกลับโกดังเรียบร้อย', stock_shortages: shortages }
      Log.info('preorder.cancelled', { preOrderId: preOrder.id, billNo: preOrder.billNo, truckId: preOrder.truckId })
      for (const change of stockChanges) Log.info('stock.changed', { reason: 'preorder_cancel', preOrderId: preOrder.id, ...change })
      for (const problem of stockProblems) Log.warn('stock.mismatch', { reason: 'preorder_cancel', preOrderId: preOrder.id, ...problem })
      return response.ok(result)

    } catch (error) {
      await trx.rollback()
      Log.fail('preorder.cancel_failed', error, { preOrderId: params.id })
      return response.badRequest({ message: publicMessage(error) })
    }
  }

  public async confirm({ params, response }: HttpContextContract) {
    // Legacy clients still create the sale separately. Do not create another sale here.
    const trx = await Database.transaction()
    try {
      const preOrder = await PreOrder.query({ client: trx })
        .where('id', params.id).forUpdate().firstOrFail()
      if (preOrder.status !== 'Pending' && preOrder.status !== 'Completed') {
        throw new Error('ยืนยันได้เฉพาะรายการที่ยังไม่ Sync/Completed เท่านั้น')
      }
      const before = preOrder.status
      preOrder.status = 'Completed'
      await preOrder.save()
      await trx.commit()
      Log.info('preorder.confirmed_legacy', { preOrderId: preOrder.id, billNo: preOrder.billNo, before, after: 'Completed' })
      return response.ok({ message: 'ยืนยันการจัดส่งเรียบร้อย' })
    } catch (error) {
      await trx.rollback()
      Log.fail('preorder.confirm_failed', error, { preOrderId: params.id })
      return response.badRequest({ message: publicMessage(error) })
    }
  }

  // GET /pre-orders/sync/:truckId (สำหรับรถดึงข้อมูลใบงาน) ทำเผื่อไว้ก่อนจ้า
  // public async syncForTruck({ params }: HttpContextContract) {
  //   const preOrders = await PreOrder.query()
  //     .where('truck_id', params.truckId)
  //     .andWhere('status', 'Pending')
  //     .preload('items', (q) => q.preload('product'))
  //     .preload('customer')
  //     .orderBy('created_at', 'asc')
  //   return preOrders
  // }


  public async update({ params, request, auth, response }: HttpContextContract) {
    const stockChanges: any[] = [] // logged after commit
    const stockProblems: any[] = []
    const trx = await Database.transaction()
    try {
      const preOrder = await PreOrder.query({ client: trx })
        .where('id', params.id)
        .forUpdate()
        .firstOrFail()

      if (preOrder.status !== 'Pending') {
        throw new Error('แก้ไขได้เฉพาะรายการที่ยังไม่ Completed/Cancelled เท่านั้น')
      }

      // 1. คืนสต็อกเดิมกลับเข้า Warehouse และลดออกจาก Truck คันเดิม (Revert Stock)
      const oldItems = await PreOrderItem.query({ client: trx }).where('pre_order_id', preOrder.id)
      for (const item of oldItems) {
        const { changes, problem } = await returnToWarehouse(trx, preOrder.truckId, item, auth.user!.id)
        stockChanges.push(...changes.map((change) => ({ step: 'revert', ...change })))
        if (problem) stockProblems.push(problem)
      }

      // 2. ลบรายการสินค้าเดิมออก
      await PreOrderItem.query({ client: trx }).where('pre_order_id', preOrder.id).delete()

      // 3. รับข้อมูลใหม่
      const { truckId, customerId, isCredit, items, totalPrice, totalDiscount, totalSoldPrice } = request.all()

      // 4. อัปเดตข้อมูล Header
      preOrder.useTransaction(trx)
      preOrder.truckId = truckId
      preOrder.customerId = customerId
      preOrder.isCredit = isCredit
      preOrder.totalPrice = totalPrice
      preOrder.totalDiscount = totalDiscount
      preOrder.totalSoldPrice = totalSoldPrice
      const changes = Log.changes(preOrder)
      await preOrder.save()

      // 5. สร้างรายการใหม่, ตัดสต็อกโกดัง และเพิ่มเข้าสต็อกรถ (Process New Items & Move Stock)
      for (const item of items) {
        // ตัดสต็อกใหม่จาก Warehouse
        const wStock = await WarehouseStock.query({ client: trx })
          .where('product_id', item.productId)
          .first()

        if (!wStock || wStock.quantity < item.quantity) {
          throw new Error(`สินค้า ${item.description || ('ID ' + item.productId)} มีไม่พอในคลัง (เหลือ ${wStock?.quantity || 0})`)
        }

        stockChanges.push({ step: 'apply', place: 'warehouse', productId: item.productId, before: wStock.quantity, after: wStock.quantity - item.quantity })
        wStock.quantity -= item.quantity
        if (wStock.quantity <= 0) {
          await wStock.delete()
        } else {
          await wStock.save()
        }

        // เพิ่มสต็อกเข้า Truck คันใหม่
        let tStock = await TruckStock.query({ client: trx })
          .where('truck_id', truckId)
          .andWhere('product_id', item.productId)
          .first()
        const truckBefore = Number(tStock?.quantity ?? 0)

        if (tStock) {
          tStock.quantity += item.quantity
          await tStock.save()
        } else {
          await TruckStock.create({
            truckId: truckId,
            productId: item.productId,
            quantity: item.quantity
          }, { client: trx })
        }
        stockChanges.push({ step: 'apply', place: 'truck', truckId, productId: item.productId, before: truckBefore, after: tStock?.quantity ?? item.quantity })

        // สร้าง Item ใหม่
        await PreOrderItem.create({
          preOrderId: preOrder.id,
          productId: item.productId,
          quantity: item.quantity,
          price: item.price,
          soldPrice: item.soldPrice,
          discount: item.discount,
          isPaid: item.isPaid
        }, { client: trx })
      }

      const shortages = await describeShortages(trx, stockProblems)
      await trx.commit()
      const result = { message: 'Update success', id: preOrder.id, stock_shortages: shortages }
      Log.info('preorder.updated', {
        preOrderId: preOrder.id, billNo: preOrder.billNo, changes, itemsBefore: oldItems.length, itemsAfter: items.length,
      })
      for (const change of stockChanges) Log.info('stock.changed', { reason: 'preorder_update', preOrderId: preOrder.id, ...change })
      for (const problem of stockProblems) Log.warn('stock.mismatch', { reason: 'preorder_update', preOrderId: preOrder.id, ...problem })
      return response.json(result)

    } catch (error) {
      await trx.rollback()
      Log.fail('preorder.update_failed', error, { preOrderId: params.id })
      for (const problem of stockProblems) Log.warn('stock.mismatch', { reason: 'preorder_update_rolled_back', preOrderId: params.id, ...problem })
      return response.status(500).json({ message: publicMessage(error) })
    }
  }
}