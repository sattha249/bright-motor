// import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Product from 'App/Models/Product'
import TruckStock from 'App/Models/TruckStock'
import WarehouseStock from 'App/Models/WarehouseStock'
import Log from 'App/Services/Log'
// note max_quantity is using for showing percent only , we not limit stock by max_quantity ja

export default class ProductsController {
  public async index({ request }: HttpContextContract) {
    const { category, brand, search, page = 1, perPage = 10 } = request.qs()
    const query = Product.query()

    if (category) query.where('category', category)
    if (brand) query.where('brand', brand)
    if (search) {
      query.where((q) => {
        q.whereILike('description', `%${search}%`)
         .orWhereILike('category', `%${search}%`)
         .orWhereILike('product_code', `%${search}%`)
         .orWhereILike('brand', `%${search}%`)
         .orWhereILike('model', `%${search}%`)
      })
    }

    const result = await query.orderBy('id', 'desc').paginate(Number(page), Number(perPage))
    Log.info('product.list', { category, brand, search, rows: result.length, total: result.total })
    return result
  }

  public async store({ request,response }: HttpContextContract) {
    const data = request.only([
      'product_code',
      'category',
      'description',
      'brand',
      'model',
      'cost_price',
      'sell_price',
      'unit',
      'zone',
      'max_quantity'
    ])
    // check duplicate product code first
    const existingProduct = await Product.findBy('product_code', data.product_code)
    if (existingProduct) {
      const errorResult = {success:false, message: 'Product code already exists' }
      Log.warn('product.create_denied', { reason: 'duplicate_code', productCode: data.product_code })
      return response.status(401).json(errorResult)
    }
    const result = await Product.create(data)
    Log.info('product.created', { productId: result.id, productCode: result.productCode })
    return result
  }

  // new api for bulk insert products from csv
  public async bulkStore({ request,response }: HttpContextContract) {
    const products = request.input('products', [])
    const createdProducts: Product[] = []
    const mapProductCode = products.map(el => el.product_code)
    const existingProducts = await Product.query().whereIn('product_code', mapProductCode).select('product_code')
    const duplicateProducts = existingProducts.map(el => el.productCode)
    if (duplicateProducts.length > 0) {
      const errorResult = {success:false, message: 'Some product codes already exist', duplicateProducts }
      Log.warn('product.bulk_create_denied', { reason: 'duplicate_code', duplicateProducts })
      return response.status(401).json(errorResult)
    }
    for (const item of products) {
        const newProduct = await Product.create({
          productCode: item.product_code,
          category: item.category,
          description: item.description,
          brand: item.brand,
          model: item.model,
          costPrice: item.cost_price,
          sellPrice: item.sell_price,
          unit: item.unit,
          zone: item.zone,
          maxQuantity: item.max_quantity || 100
        })
        createdProducts.push(newProduct)
        Log.info('product.created', { productId: newProduct.id, productCode: newProduct.productCode, bulk: true })
      }
    const result = { createdProducts }
    Log.info('product.bulk_created', { items: createdProducts.length })
    return result
  }

  public async show({ params }: HttpContextContract) {
    const product = await Product.findOrFail(params.id)
    Log.info('product.viewed', { productId: product.id })
    return product
  }

  public async update({ params, request }: HttpContextContract) {
    const product = await Product.findOrFail(params.id)
    const data = request.only([
      'category',
      'description',
      'brand',
      'model',
      'cost_price',
      'sell_price',
      'unit',
      'zone',
      'max_quantity'
    ])

    product.merge(data)
    const changes = Log.changes(product)
    await product.save()
    Log.info('product.updated', { productId: product.id, productCode: product.productCode, changes })
    return product
  }

  public async destroy({auth,response, params }: HttpContextContract) {
    const authUser =  auth.user
    if (authUser?.role !== 'admin') {
      Log.warn('product.delete_denied', { productId: params.id })
      return response.status(401).json({success:false, message: 'Only admin can delete' })
    }
    const product = await Product.findOrFail(params.id)
    // delete product from truckstock too
    let productToDelete = product.toJSON()
    await TruckStock.query().where('product_id', productToDelete.id).delete()
    await WarehouseStock.query().where('product_id', productToDelete.id).delete()
    await product.delete()
    Log.info('product.deleted', { productId: productToDelete.id, record: productToDelete })
    return { message: 'Deleted successfully' }
  }

  public async validateCodes({ request, response }: HttpContextContract) {
    const codes = request.input('codes', [])
    
    if (!codes || codes.length === 0) {
      return response.ok([])
    }

    // ค้นหาสินค้าที่มีรหัสตรงกับใน list
    const products = await Product.query()
      .whereIn('product_code', codes)
      .select('id', 'product_code', 'description', 'brand', 'unit') // เลือกเฉพาะ field ที่จำเป็น

    Log.info('product.codes_checked', { asked: codes.length, found: products.length })
    return response.ok(products)
  }
  
}