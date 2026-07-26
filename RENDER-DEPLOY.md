# Deploy ke Render Web Service — native Node.js

Project ini dibuat supaya tetap berhasil ketika Render memakai Build Command default `npm install`.
File `.npmrc` otomatis melewati development dependencies, sehingga `mongodb-memory-server`, ESLint, dan nodemon tidak dipasang pada server produksi.

Project ini tidak menggunakan Docker. Pilih **Web Service** dengan runtime **Node**.

## Pengaturan Web Service

- Service Type: `Web Service`
- Runtime: `Node` (bukan Docker)
- Root Directory: kosong (repository root)
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Build Command yang lebih deterministik juga didukung:

```bash
npm ci --omit=dev --no-audit --no-fund && npm run build:render
```

## Node.js

Project mendukung Node.js `20.5.0` sampai sebelum Node 23.
Blueprint memilih `20.18.1`, tetapi service lama yang masih memiliki `NODE_VERSION=20.5.0` juga kompatibel.

## Environment wajib

```text
BOT_TOKEN
ADMIN_ID
ADMIN_USERNAME
MONGODB_URI
NODE_ENV=production
```

Opsional:

```text
WEBHOOK_URL=https://nama-service.onrender.com
```

Tanpa `WEBHOOK_URL`, bot memakai long polling. Jangan menjalankan lebih dari satu instance long-polling dengan token bot yang sama.

## Setelah mengganti source

1. Pastikan branch yang dipilih berisi `package.json`, `.npmrc`, `.node-version`, dan `src/app.js` di root.
2. Pilih **Manual Deploy → Clear build cache & deploy**.
3. Build yang benar menampilkan:

```text
Render preflight PASS (...)
```

4. Runtime yang benar menampilkan:

```text
HTTP server listening on :<PORT>
MongoDB connected
Application bootstrap completed
```

Endpoint `/health` mengikat port segera saat proses start. Jika environment variable atau MongoDB salah, endpoint mengembalikan status 503 dengan penyebab yang jelas dan deploy gagal, bukan terlihat macet tanpa informasi.

## Pengujian lokal

Produksi:

```bash
rm -rf node_modules
npm install
npm run build
npm start
```

Development dan regression test:

```bash
rm -rf node_modules
npm ci --include=dev
npm run lint
npm run test:deploy
npm run test:rdp-all-os
```
