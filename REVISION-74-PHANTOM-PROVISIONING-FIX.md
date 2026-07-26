# Revision 74 — Phantom RDP Provisioning Counter Fix

## Masalah

Dashboard **RDP Management** memakai filter provisioning yang berbeda dan lebih longgar daripada halaman **Provisioning Realtime**.

Filter lama menganggap setiap order yang masih menyimpan `rdpState` instalasi sebagai provisioning, walaupun order tersebut sudah gagal. Akibatnya data provisioning lama yang gagal dapat muncul lagi pada angka `🚀 Provisioning`.

## Perbaikan

`src/handlers/rdpManagementHandler.js` sekarang menggunakan langsung:

- `provisioningFilter()` dari `rdpProvisioningAdminHandler.js`
- `queueFilter()` dari `rdpProvisioningAdminHandler.js`

Dengan begitu angka dashboard dan isi daftar realtime selalu memakai definisi yang sama.

Order hanya dihitung sebagai provisioning aktif ketika:

- kategori `rdp`;
- status `rdp_processing`;
- provisioning benar-benar pernah dimulai;
- `provisionStatus` bukan kosong, queued, success, atau failed;
- `rdpState` bukan QUEUED, COMPLETED, atau FAILED;
- heartbeat worker masih hidup dalam batas 5 menit.

Data gagal lama dan heartbeat stale tidak lagi dihitung sebagai provisioning.

## Regression test

Ditambahkan:

- `tests/revision74-rdp-dashboard-phantom-provisioning.test.js`
- script `npm run test:revision74`
