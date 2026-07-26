# Revision 67 — Windows Server client-parity (25 menit)

Revisi ini **hanya** berlaku untuk:

- Windows Server 2019
- Windows Server 2022
- Windows Server 2025

Ketiganya sekarang mengikuti alur yang sama dengan Windows 10/11 yang sudah stabil:

1. Resolve ISO dan exact WIM Desktop Experience.
2. Preflight dari VPS.
3. Jalankan launcher `reinstall.sh windows` yang sama.
4. Pantau reboot Ubuntu → Alpine/installer → Windows menggunakan loop yang sama.
5. Tunggu callback finalizer Windows.
6. Validasi RDP/TLS dan login seperti Windows lainnya.

Perbedaan Server-only lama telah dihapus:

- Tidak ada ETA 45 menit.
- Tidak ada perpanjangan 45 → 75 menit.
- Tidak ada jalur monitor khusus Server.
- Batas monitor instalasi Server 2019/2022/2025 adalah **25 menit maksimal**.

Windows 10/11, Tiny10/11, Server 2012/2016, Linux RDP, pembayaran, antrean, dan provisioning VPS tidak diubah oleh kebijakan ini.
