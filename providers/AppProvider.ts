import type { ApplicationContract } from '@ioc:Adonis/Core/Application'

export default class AppProvider {
  constructor (protected app: ApplicationContract) {
  }

  public register () {
    // Register your own bindings
  }

  public async boot () {
    // IoC container is ready
  }

  public async ready () {
    if (this.app.environment !== 'web') return
    const { default: Log } = await import('App/Services/Log')
    Log.info('app.ready', { pid: process.pid, node: process.version, env: process.env.NODE_ENV })
    // Only observes: the process still crashes and pm2 still restarts it.
    process.on('uncaughtExceptionMonitor', (error) => Log.error('app.crashed', error))
  }

  public async shutdown () {
    if (this.app.environment !== 'web') return
    const { default: Log } = await import('App/Services/Log')
    Log.info('app.shutdown', { pid: process.pid })
  }
}
