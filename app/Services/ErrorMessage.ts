const GENERAL = 'เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่อีกครั้ง'
const FIELDS = {
  username: 'ชื่อผู้ใช้', email: 'อีเมล', fullname: 'ชื่อ-นามสกุล', tel: 'เบอร์โทร',
}

/** Knex puts the whole query, bound values included, in the messages of failed queries. */
export function hasQueryText(message: string): boolean {
  return /^(select|insert|update|delete|alter|create|drop)\s.* - |^Undefined binding/is.test(message)
}

/** True when we said no on purpose (a rule, or a 4xx), false when something broke. */
export function isRefusal(error: any): boolean {
  if (error?.status >= 400 && error?.status < 500) return true
  return error?.constructor === Error && !(error as any).code && !(error as any).status && !hasQueryText(error.message)
}

/** The text a client may see. The full error belongs in the log. */
export function publicMessage(error: any): string {
  if (isRefusal(error)) return error.message
  if (error?.code === 'ER_DUP_ENTRY') {
    const field = /_(username|email|fullname|tel)_unique/.exec(error.sqlMessage || '')?.[1]
    return `${field ? FIELDS[field] : 'ข้อมูล'}นี้มีอยู่ในระบบแล้ว`
  }
  return GENERAL
}
