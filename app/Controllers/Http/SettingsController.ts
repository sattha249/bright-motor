import type { HttpContextContract } from '@ioc:Adonis/Core/HttpContext'
import Application from '@ioc:Adonis/Core/Application'
import fs from 'fs'
import path from 'path'
import Log from 'App/Services/Log'

export default class SettingsController {
  private qrCodePath = 'uploads/qrcode/qrcode.png' // เก็บชื่อไฟล์ไว้ตรงนี้
  private apkFolderName = 'bmt-apk' // hardcode because we will never change this ja
  private apkFileName = 'bright-motor.apk' 

  // GET /setting/qrcode
  public async getQrCode({ response }: HttpContextContract) {
    const fullPath = path.join(Application.publicPath(), this.qrCodePath)

    if (!fs.existsSync(fullPath)) {
      Log.warn('qrcode.missing')
      return response.status(404).send({ message: 'QR code not found' })
    }

    Log.info('qrcode.downloaded')
    return response.download(fullPath)
  }

  public async uploadQrCode({ request, response }: HttpContextContract) {
    const qrFile = request.file('qrcode', {
      extnames: ['png', 'jpg', 'jpeg'],
      size: '2mb',
    })

    if (!qrFile) {
      Log.warn('qrcode.upload_denied', { reason: 'no_file' })
      return response.badRequest({ message: 'No file uploaded' })
    }

    if (!qrFile.isValid) {
      Log.warn('qrcode.upload_denied', { reason: 'invalid_file', errors: qrFile.errors })
      return response.badRequest(qrFile.errors)
    }

    const targetDir = path.join(Application.publicPath(), 'uploads/qrcode')
    const targetPath = path.join(targetDir, 'qrcode.png')

    fs.mkdirSync(targetDir, { recursive: true })

    await qrFile.move(targetDir, {
      name: 'qrcode.png',
      overwrite: true,
    })

    const result = { message: 'QR code uploaded successfully' }
    Log.info('qrcode.uploaded', { originalName: qrFile.clientName, size: qrFile.size })
    return response.ok(result)
  }

  // GET /settings/download-app
  public async downloadApp({ response }: HttpContextContract) {
    let apkPath = path.join(Application.appRoot, '..', this.apkFolderName, this.apkFileName)

    // หากไม่พบไฟล์ใน path แรก (เช่น ใน production ที่รันจากโฟลเดอร์ build) ให้ถอยออกอีก 1 ขั้น
    if (!fs.existsSync(apkPath)) {
      const prodPath = path.join(Application.appRoot, '..', '..', this.apkFolderName, this.apkFileName)
      if (fs.existsSync(prodPath)) {
        apkPath = prodPath
      }
    }

    if (!fs.existsSync(apkPath)) {
      Log.error('app_download.missing', new Error('APK file not found'), { apkPath })
      return response.status(404).send({ message: 'Application file not found' })
    }

    Log.info('app_download.started', { apkPath })
    return response.attachment(apkPath, 'bright-motor.apk') // บังคับให้ดาวน์โหลดเป็นไฟล์ชื่อนี้
  }
}
