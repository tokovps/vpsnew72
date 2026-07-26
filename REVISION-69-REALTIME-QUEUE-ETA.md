# Revision 69 — Pre-check Nonblocking dan ETA Antrean Realtime

Revisi ini hanya menyentuh alur pre-check provider, antrean provisioning, dan tampilan estimasi antrean yang diminta.

## Perubahan utama

1. **Pre-check tetap berjalan**
   - Token/provider tetap diperiksa sebelum checkout.
   - Token `READY` ditampilkan sebagai siap langsung.
   - Token `LOCKED` karena sedang provisioning tetap dianggap tersedia untuk pemesanan melalui antrean.
   - Provider yang benar-benar tidak aktif, gagal health check, tidak memiliki kuota, atau tidak mendukung region/OS tetap dapat memblokir order demi mencegah pembayaran yang tidak dapat diproses.

2. **Provider sibuk tidak memblokir QRIS**
   - OS tetap dapat dipilih ketika token yang valid sedang `LOCKED`.
   - User tetap dapat membuat invoice dan QRIS.
   - Setelah pembayaran terkonfirmasi webhook, order masuk antrean provisioning maksimal 10 user sesuai Revision 68.

3. **ETA antrean menggunakan kondisi provisioning sebenarnya**
   - Estimasi membaca data yang sama dengan kartu progress RDP aktif: `rdpFinishBy`, `rdpProgressPct`, `rdpState`, dan profil estimasi OS.
   - Untuk lebih dari satu token/provider, antrean disimulasikan pada lane token yang benar-benar tersedia/terkunci.
   - Order antrean di depan dihitung berdasarkan profil durasi OS masing-masing.
   - Jika proses aktif melewati target, user diberi keterangan jujur bahwa target telah terlewati; countdown tidak dipalsukan menjadi selesai.

4. **Tombol refresh estimasi**
   - Kartu antrean memiliki tombol `🔄 CHECK / REFRESH ESTIMASI`.
   - Tombol membaca ulang database dan mengedit pesan yang sama dengan posisi, progress aktif, ETA proses aktif, serta estimasi giliran terbaru.
   - Callback hanya dapat digunakan oleh pemilik order.

5. **Saat giliran dimulai**
   - Tombol antrean dihapus.
   - Pesan diubah menjadi pemberitahuan bahwa provisioning milik user telah dimulai.

## File utama yang direvisi

- `src/Bot.js`
- `src/handlers/orderHandler.js`
- `src/handlers/userHandler.js`
- `src/models/Order.js`
- `src/queues/provisionQueue.js`
- `src/services/rdpOsAvailabilityService.js`
- `src/services/provisionQueueEtaService.js` (baru)
- `src/services/provisionQueueUxService.js`
- `tests/revision69-realtime-queue-estimate.test.js` (baru)

## Catatan deployment

Jalankan instalasi dependency seperti biasa pada server/Render. Setelah environment dan MongoDB tersedia, jalankan:

```bash
npm run test:revision69
```

Tidak ada token provider, kredensial payment gateway, atau nilai `.env` yang ditambahkan ke arsip hasil revisi.
