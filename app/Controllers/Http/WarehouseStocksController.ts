
// 📁 app/Controllers/Http/WarehouseStocksController.ts
import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import WarehouseStock from 'App/Models/WarehouseStock'
import TruckStock from 'App/Models/TruckStock'
import StockLog from 'App/Models/StockLog'
import Log from 'App/Services/Log'

export default class WarehouseStocksController {
  public async index({ request }) {
    const page = request.input('page', 1)
    const limit = request.input('limit', 10)
    const orderBy = request.input('orderBy','quantity')
    const sort = request.input('sort','asc')
    const search = request.input('search', '').trim()
    const query = WarehouseStock.query().preload('product')

    if (search) {
      query.whereHas('product', (builder) => {
        builder
        .whereILike('description', `%${search}%`)
         .orWhereILike('category', `%${search}%`)
         .orWhereILike('brand', `%${search}%`)
         .orWhereILike('model', `%${search}%`)
      })
    }
    query.orderBy(orderBy,sort)
    const result = await query.paginate(page, limit)
    Log.info('warehouse.list', { search, rows: result.length, total: result.total })
    return result
  }

  public async show({ params }: HttpContextContract) {
    const result = await WarehouseStock.query().where('product_id', params.productId).preload('product')
    Log.info('warehouse.viewed', { productId: params.productId, quantity: result[0]?.quantity ?? null })
    return result
  }

  public async import({ request, auth , response }: HttpContextContract) {
    const { products } = request.only(['products'])
    const user = auth.user!
    if (user.role !== 'admin' && user.role !== 'warehouse') {
       const errorResult = {success: false, message: 'คุณไม่มีสิทธิ์ในการนำเข้าสินค้า' }
       Log.warn('stock.import_denied', { items: products?.length })
       return response.status(500).json(errorResult)
    }
    try{
    let createdStocks = []
    for (const product of products) {
    const stock = await WarehouseStock.firstOrCreate(
      { productId : product.productId },
    )
    stock.updatedBy = user.id
    let quantity = stock.quantity || 0
    stock.quantity = quantity + product.quantity
    await stock.save()
    Log.info('stock.changed', { reason: 'import', place: 'warehouse', productId: product.productId, before: quantity, after: stock.quantity })

    createdStocks.push({
      productId: product.productId,
      quantity: product.quantity,
      sourceType: 'warehouse',
      sourceId: 1, 
      targetType: 'warehouse',
      targetId: 1, 
      type: 'import',
      userId: user.id,
    })

    }
    await StockLog.createMany(createdStocks)
    const result = { success: true, message: 'นำเข้าสินค้าเรียบร้อยแล้ว' ,detail : createdStocks }
    Log.info('stock.imported', { items: createdStocks.length })
    return result
    }catch(err){
      const errorResult = { success: false, message: 'เกิดข้อผิดพลาดในการนำเข้าสินค้า' }
      Log.error('stock.import_failed', err, { items: products?.length })
      return response.status(500).json(errorResult)
    }
  }

  public async moveToTruck({ request,response, auth }: HttpContextContract) {
    const { products, truckId } = request.only(['products', 'truckId'])
    if (auth.user?.role == 'truck') {
      const errorResult = {success:false, message: 'คุณไม่มีสิทธิ์ในการย้ายสินค้า' }
      Log.warn('stock.move_denied', { to: 'truck', truckId })
      return response.status(401).json(errorResult)
    }
    try{
    let createdStocks  = []
    for (const product of products) {
    // TODO make it to many items
    const warehouseStock = await WarehouseStock.query()
      .where('product_id', product.productId)
      .firstOrFail()
    if (warehouseStock.quantity < product.quantity) {
      const errorResult = {success:false, message: 'ไม่สามารถย้ายสินค้าได้ เนื่องจากปริมาณในโกดังไม่เพียงพอ' }
      // Items before this one have already moved: this endpoint has no transaction.
      Log.warn('stock.insufficient', {
        reason: 'move_to_truck', place: 'warehouse', truckId, productId: product.productId,
        available: warehouseStock.quantity, requested: product.quantity, alreadyMoved: createdStocks.length,
      })
      return response.status(400).json(errorResult)
    }


    // เพิ่มสินค้าลงในรถ
    const truckStock = await TruckStock.query()
      .where('truck_id', truckId)
      .where('product_id', product.productId)
      .first()

    // ลดสินค้าในโกดัง
    const warehouseBefore = warehouseStock.quantity
    const truckBefore = Number(truckStock?.quantity ?? 0)
    warehouseStock.quantity -= product.quantity
    if (warehouseStock.quantity <= 0) {
      await warehouseStock.delete()
    } else {
      await warehouseStock.save()
    }

    if (truckStock) {
      truckStock.quantity += product.quantity
      await truckStock.save()
    } else {
      await TruckStock.create({
        truckId,
        productId:product.productId,
        quantity:product.quantity,
      })
    }
    Log.info('stock.changed', { reason: 'move_to_truck', place: 'warehouse', productId: product.productId, before: warehouseBefore, after: warehouseStock.quantity })
    Log.info('stock.changed', { reason: 'move_to_truck', place: 'truck', truckId, productId: product.productId, before: truckBefore, after: truckStock?.quantity ?? product.quantity })

    createdStocks.push({
      productId: product.productId,
      quantity: product.quantity,
      targetId: truckId,
      sourceType: 'warehouse',
      sourceId: warehouseStock.id,
      targetType: 'truck',
      targetId: truckId,
      type: 'move',
      userId: auth.user!.id,
    })

  }

    await StockLog.createMany(createdStocks)

    const result = {success:true, message: 'ย้ายสินค้าไปยังรถสำเร็จ' }
    Log.info('stock.moved', { to: 'truck', truckId, items: createdStocks.length })
    return response.status(200).json(result)
    } catch (error) {
    Log.fail('stock.move_failed', error, { to: 'truck', truckId, items: products?.length })
    return response.status(500).json({success:false, message: 'เกิดข้อผิดพลาดในการย้ายสินค้า' })
    }
  }

  async moveToWarehouse({ request,response, auth }: HttpContextContract) {
    const { productId, truckId, quantity } = request.only(['productId', 'truckId','quantity'])
    if (auth.user?.role == 'truck') {
      const errorResult = {success:false, message: 'คุณไม่มีสิทธิ์ในการย้ายสินค้า' }
      Log.warn('stock.move_denied', { to: 'warehouse', truckId, productId })
      return response.status(401).json(errorResult)
    }
    try{
    let createdStocks  = []
    // TODO make it to many items
    const truckStock = await TruckStock.query()
      .where('truck_id', truckId)
      .where('product_id', productId)
      .firstOrFail()
    if (truckStock.quantity < quantity) {
      const errorResult = {success:false, message: 'ไม่สามารถย้ายสินค้าได้ เนื่องจากปริมาณในรถไม่เพียงพอ' }
      Log.warn('stock.insufficient', { reason: 'move_to_warehouse', place: 'truck', truckId, productId, available: truckStock.quantity, requested: quantity })
      return response.status(400).json(errorResult)
    }

    // เพิ่มสินค้าลงในโกดัง
    const warehouseStock = await WarehouseStock.query()
      .where('product_id', productId)
      .first()
    const warehouseBefore = Number(warehouseStock?.quantity ?? 0)
    const truckBefore = truckStock.quantity
    if (warehouseStock) {
      warehouseStock.quantity += quantity
      await warehouseStock.save()
    } else {
      await WarehouseStock.create({
        productId:productId,
        quantity:quantity,
        updatedBy: auth.user!.id,
      })
    }

    // ลดสินค้าในรถ
    truckStock.quantity -= quantity
    if (truckStock.quantity <= 0) {
      await truckStock.delete()
    }
    else{
      await truckStock.save()
    }
    Log.info('stock.changed', { reason: 'move_to_warehouse', place: 'truck', truckId, productId, before: truckBefore, after: truckStock.quantity })
    Log.info('stock.changed', { reason: 'move_to_warehouse', place: 'warehouse', productId, before: warehouseBefore, after: warehouseStock?.quantity ?? quantity })
    createdStocks.push({
      productId: productId,
      quantity: quantity,
      sourceId: truckStock.id,
      sourceType: 'truck',
      targetType: 'warehouse',
      type: 'move',
      userId: auth.user!.id,
    })


    await StockLog.createMany(createdStocks)

    const result = {success:true, message: 'ย้ายสินค้าไปยังโกดังสำเร็จ' }
    Log.info('stock.moved', { to: 'warehouse', truckId, productId, quantity })
    return response.status(200).json(result)
    } catch (error) {
    Log.fail('stock.move_failed', error, { to: 'warehouse', truckId, productId, quantity })
    return response.status(500).json({success:false, message: 'เกิดข้อผิดพลาดในการย้ายสินค้า' })
    }
  }
}
