# Revision 71 — RDP Provisioning Realtime Bersih

Perubahan ini hanya menyentuh daftar **Admin Panel → RDP Management → Provisioning Realtime**.

- Hanya order RDP dengan status `rdp_processing`, state instalasi aktif, dan heartbeat worker maksimal 5 menit yang ditampilkan.
- Order antrean (`QUEUED`), selesai (`COMPLETED`/`success`), gagal (`FAILED`/`failed`), record legacy, heartbeat kosong, dan heartbeat stale tidak ditampilkan.
- Tombol detail lama tidak lagi dapat membuka job yang sudah tidak aktif; admin dikembalikan ke daftar provisioning aktif.
- Antrean tetap tersedia pada menu Antrean RDP dan filter antrean menerima status RDP terbaru `rdp_processing`.
- Progress, tahap OS, heartbeat, dan ETA tetap berasal dari telemetry worker asli; panel admin tidak menaikkan progress sendiri.

Batas heartbeat aktif: 5 menit. Worker normal memperbarui heartbeat jauh lebih sering, sehingga record lama otomatis hilang dari monitor tanpa menghapus data histori MongoDB.
