module.exports = {
  apps: [
    {
      name: 'brightmotor-api',
      script: './build/server.js', // ชี้ไปที่ไฟล์ที่ Build เสร็จแล้ว
      instances: 'max', // ใช้ทุก Core ของ CPU
      exec_mode: 'cluster', // เปิดโหมด Cluster
      autorestart: true, // ให้รันใหม่ถ้าระบบล่ม
      watch: false, // Production ห้ามเปิด watch
      max_memory_restart: '600M', // รีสตาร์ทถ้ากินแรมเกิน 600MB (เครื่องมี RAM 2GB, ไม่มี swap)
      exp_backoff_restart_delay: 100, // ถ้า crash ซ้ำ ๆ ให้รอนานขึ้นเรื่อย ๆ ก่อน restart (สูงสุด 15s)
      kill_timeout: 5000, // ให้เวลา 5s ปิด connection ก่อนโดน kill ตอน reload/restart
      env: {
        NODE_ENV: 'production',
        PORT: 3333, // พอร์ตที่ App จะรัน
      },
      // ตั้งค่า Log (PM2 จะจัดการ Rotate ให้ตาม Step 1)
      error_file: './logs/err.log',
      out_file: './logs/out.log',
      merge_logs: true,
      time: true, // ใส่ timestamp ใน log
    },
  ],
}
