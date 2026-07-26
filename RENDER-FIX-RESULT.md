# Render deploy final fix

Perubahan utama:

- Default `npm install` hanya memasang runtime dependencies melalui `.npmrc`.
- Tidak ada download `mongodb-memory-server` pada build produksi.
- `postinstall` menjalankan preflight dan mencetak hasil yang jelas.
- Node 20.5.x, Node 20 LTS, dan Node 22 didukung.
- Server membuka `PORT` sebelum koneksi database dan inisialisasi Telegram selesai.
- `/health` tersedia saat bootstrap dan menampilkan fase/error startup.
- `/ready` hanya 200 setelah bootstrap aplikasi selesai.
- MongoDB memiliki retry terbatas dengan pesan error per percobaan.
- Disediakan `render.yaml`, `.node-version`, dan `.nvmrc` untuk Render Web Service native Node.js. `Dockerfile` sengaja tidak disertakan.

Verifikasi dilakukan dari install bersih menggunakan default `npm install`, production audit, lint, deploy smoke test, dan seluruh regression test RDP.
