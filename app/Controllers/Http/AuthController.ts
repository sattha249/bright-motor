// app/Controllers/Http/AuthController.ts
import { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import User from 'App/Models/User'
import Hash from '@ioc:Adonis/Core/Hash'
import Truck from 'App/Models/Truck'
import Log from 'App/Services/Log'

export default class AuthController {
  public async register({ auth, request, response }: HttpContextContract) {
    const authUser = auth.user
    const data = request.only(['username', 'email', 'password', 'role', 'fullname', 'tel'])
    if (authUser?.role !== 'admin') {
      Log.warn('user.create_denied', { username: data.username })
      return response.status(401).json({ sucees: false, message: 'Only admin can register' })
    }
    const user = await User.create(data)
    Log.info('user.created', { userId: user.id, username: user.username, role: user.role })
    return user
  }

  public async login({ request, auth, response }: HttpContextContract) {
    const { username, password } = request.only(['username', 'password'])

    const user = await User.query().where('username', username).firstOrFail().catch((error) => {
      Log.fail('auth.login_failed', error, { username })
      throw error
    })
    const isPasswordValid = await Hash.verify(user.password, password)
    if (!isPasswordValid) {
      Log.warn('auth.login_failed', { username, userId: user.id, reason: 'wrong_password' })
      return response.unauthorized({ message: 'Invalid credentials' })
    }

    const token = await auth.use('api').generate(user)
    Log.info('auth.login', { userId: user.id, username: user.username, role: user.role })
    return response.status(200).json(token)
  }

  public async logout({ auth }: HttpContextContract) {
    const userId = auth.user?.id
    await auth.use('api').revoke()
    Log.info('auth.logout', { userId })
    const result = { message: 'Logged out successfully' }
    return result
  }

  public async getProfile({ auth, response }: HttpContextContract) {
    const user = auth.user!
    const truck = await Truck.query().where('userId', user.id).first()
    const userWithTruck = {
      ...user.serialize(),
      truck_id: truck ? truck.id : null,
    }
    Log.info('user.profile_viewed', { truckId: userWithTruck.truck_id })
    return response.ok(userWithTruck)
  }

  public async updateProfile({ auth, request, response }: HttpContextContract) {
    const user = auth.user!

    const payload = request.only(['fullname', 'email', 'tel', 'username'])


    if (payload.email && payload.email !== user.email) {
      const exists = await User.query().where('email', payload.email).first()
      if (exists) {
        Log.warn('user.update_denied', { userId: user.id, reason: 'duplicate_email', email: payload.email })
        return response.badRequest({ message: 'Email already taken' })
      }
    }

    if (payload.username && payload.username !== user.username) {
      const exists = await User.query().where('username', payload.username).first()
      if (exists) {
        Log.warn('user.update_denied', { userId: user.id, reason: 'duplicate_username', username: payload.username })
        return response.badRequest({ message: 'Username already taken' })
      }
    }

    user.merge(payload)
    const changes = Log.changes(user)
    await user.save()

    Log.info('user.updated', { userId: user.id, self: true, changes })
    return response.ok(user)
  }
  // implement by these 
  //   Route.get('users', 'AuthController.listUsers').middleware('auth')
  // Route.put('users/:id', 'AuthController.updateUser').middleware('auth')
  // Route.delete('users/:id', 'AuthController.deleteUser').middleware('auth')
  public async listUsers({ auth, request, response }: HttpContextContract) {
    // make it query by qs too
    const { role, search, page = 1, perPage = 10 } = request.qs()

    const authUser = auth.user
    if (authUser?.role !== 'admin') {
      Log.warn('user.list_denied')
      return response.status(401).json({ success: false, message: 'Only admin can list users' })
    }
    let users = User.query().select('id', 'username', 'email', 'role', 'fullname', 'tel', 'createdAt', 'updatedAt')
    if (role) users = users.where('role', role)
    if (search) {
      users = users.where((q) => {
        q.whereILike('fullname', `%${search}%`)
          .orWhereILike('email', `%${search}%`)
          .orWhereILike('username', `%${search}%`)
          .orWhereILike('tel', `%${search}%`)
      })
    }
    users = await users.orderBy('id', 'desc').paginate(Number(page), Number(perPage))
    Log.info('user.list', { role, search, rows: (users as any).length, total: (users as any).total })
    return response.ok(users)
  }

  public async updateUser({ auth, request, response, params }: HttpContextContract) {
    const authUser = auth.user
    if (authUser?.role !== 'admin') {
      Log.warn('user.update_denied', { userId: params.id, reason: 'not_admin' })
      return response.status(401).json({ success: false, message: 'Only admin can update users' })
    }
    const user = await User.findOrFail(params.id)
    const payload = request.only(['fullname', 'email', 'tel', 'username', 'role'])

    if (payload.email && payload.email !== user.email) {
      const exists = await User.query().where('email', payload.email).first()
      if (exists) {
        Log.warn('user.update_denied', { userId: user.id, reason: 'duplicate_email', email: payload.email })
        return response.badRequest({ message: 'Email already taken' })
      }
    }

    if (payload.username && payload.username !== user.username) {
      const exists = await User.query().where('username', payload.username).first()
      if (exists) {
        Log.warn('user.update_denied', { userId: user.id, reason: 'duplicate_username', username: payload.username })
        return response.badRequest({ message: 'Username already taken' })
      }
    }
    user.merge(payload)
    const changes = Log.changes(user)
    await user.save()
    Log.info('user.updated', { userId: user.id, changes })
    return response.ok(user)
  }
  public async deleteUser({ auth, response, params }: HttpContextContract) {
    const authUser = auth.user
    if (authUser?.role !== 'admin') {
      Log.warn('user.delete_denied', { userId: params.id })
      return response.status(401).json({ success: false, message: 'Only admin can delete users' })
    }
    const user = await User.findOrFail(params.id)
    await user.delete()
    Log.info('user.deleted', { userId: user.id, record: user.serialize() })
    const result = { message: 'User deleted successfully' }
    return response.ok(result)
  }
}