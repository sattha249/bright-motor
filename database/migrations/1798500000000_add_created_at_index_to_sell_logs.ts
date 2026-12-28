import BaseSchema from '@ioc:Adonis/Lucid/Schema'

export default class extends BaseSchema {
  protected tableName = 'sell_logs'

  public async up () {
    this.schema.alterTable(this.tableName, (table) => {
      table.index(['created_at'])
    })
  }

  public async down () {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['created_at'])
    })
  }
}
