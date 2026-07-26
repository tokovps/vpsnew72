# Revision 70 — Admin RDP Management Realtime & Terpisah

## Ruang lingkup

Revisi ini hanya mengubah pemisahan pengelolaan VPS/RDP di panel admin serta pemantauan provisioning RDP. Alur pembelian, QRIS, webhook, antrean, dan fitur lain dari revisi sebelumnya tetap dipertahankan.

## Perubahan

### 1. VPS Management khusus VPS

- Daftar aktif, detail, pencarian, aksi provider, suspended, dan garansi pada menu VPS Management sekarang dibatasi dengan `lifecycle: vps`.
- Resource RDP tidak lagi tercampur di daftar VPS aktif maupun daftar VPS suspended.

### 2. RDP Management khusus RDP

Menu RDP Management memiliki halaman sendiri untuk:

- Provisioning RDP realtime.
- Antrean RDP.
- RDP aktif.
- RDP suspended dan garansi.
- Pencarian RDP.
- Pemeriksaan kesehatan provider yang sudah tersedia pada sistem.

Semua query detail dan aksi RDP dibatasi dengan `lifecycle: rdp` agar data VPS tidak ikut tampil atau terubah.

### 3. Monitor provisioning RDP berdasarkan telemetry asli

Halaman provisioning admin membaca data yang ditulis worker/provisioning engine ke database, termasuk:

- OS Windows yang sedang dipasang.
- Persentase aktual `rdpProgressPct`.
- State dan stage instalasi aktual.
- Waktu stage terakhir berubah.
- Heartbeat worker terakhir.
- Waktu proses dimulai dan elapsed time.
- Target selesai/ETA yang tersimpan pada order.
- Provider, instance ID, dan IP jika sudah tersedia.

Panel admin tidak menambah persentase sendiri dan tidak menjalankan countdown palsu. Jika target waktu telah terlewati, panel menampilkan bahwa target terlewati beserta durasinya, bukan memalsukan sisa waktu.

### 4. Refresh data realtime

Daftar dan detail provisioning memiliki tombol refresh. Saat ditekan, bot membaca ulang telemetry terbaru dari database dan memperbarui pesan admin.

Status heartbeat dibedakan menjadi hidup, terlambat, atau stale berdasarkan waktu update worker yang sebenarnya.

### 5. RDP Suspended & Garansi

- Menu RDP Suspended & Garansi dibuat terpisah dari VPS.
- Alur daftar, detail, status pemrosesan, dan tindakan garansi mengikuti pola VPS Management, tetapi hanya berlaku untuk resource dengan `lifecycle: rdp`.
- Label notifikasi insiden dan health check menyesuaikan jenis resource, sehingga RDP ditulis sebagai RDP dan VPS tetap ditulis sebagai VPS.

## File utama

- `src/handlers/rdpManagementHandler.js`
- `src/handlers/rdpProvisioningAdminHandler.js`
- `src/handlers/vpsManagementHandler.js`
- `src/Bot.js`
- `src/services/providerIncidentService.js`
- `src/health/vpsHealth.js`
- `tests/revision70-admin-rdp-management.test.js`

## Catatan pengujian

Pengujian statis, routing, lifecycle scoping, telemetry realtime, ETA, heartbeat, suspended/garansi, dan regresi revisi antrean sebelumnya telah dijalankan. Uji langsung terhadap akun provider dan payment gateway produksi tidak dijalankan karena kredensial produksi tidak tersedia di workspace.
