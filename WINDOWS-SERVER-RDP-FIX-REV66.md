> **Catatan Revision 67:** kebijakan ETA 45 menit dan grace sampai 75 menit di bawah ini sudah digantikan. Server 2019/2022/2025 sekarang memakai alur Windows-client dengan batas 25 menit. Lihat `WINDOWS-SERVER-CLIENT-PARITY-REV67.md`.

# Windows Server RDP Fix — Revision 66

## Scope

Perbaikan ini hanya mengubah alur instalasi RDP Windows Server 2019, 2022, dan 2025. Alur VPS, Linux, Windows lain, pembayaran AutoGoPay 1 detik, dan paid-provider queue tetap dipertahankan.

## Akar masalah

Bot lama mengirim nilai `SERVERSTANDARD` sebagai `--image-name`. Nilai itu adalah EditionID, sedangkan installer pasca-reboot mencocokkan nama image WIM secara persis. Pada media retail/evaluation, nama aktual biasanya berbentuk `Windows Server <tahun> Standard [Evaluation] (Desktop Experience)`. Ketika tidak cocok, installer menunggu input manual pada `/image-name`, sehingga provisioning terlihat berhenti sampai timeout.

## Perbaikan

- Resolver WIM runtime membaca daftar image aktual dari `install.wim`.
- Otomatis memilih **Standard + Desktop Experience** untuk Server 2019, 2022, dan 2025.
- Mendukung label retail maupun Evaluation tanpa mengandalkan nama hardcoded tunggal.
- Server Core dan Datacenter tidak dipilih secara tidak sengaja.
- Jika media benar-benar tidak memiliki image yang sesuai, installer gagal cepat dengan kode diagnostik, bukan menunggu input tanpa batas.
- Telemetry pasca-reboot membaca status Alpine/installer secara read-only.
- Jendela normal 45 menit dapat diperpanjang sekali sampai batas mutlak 75 menit hanya untuk Server 2019/2022/2025 ketika proses masih plausibel aktif.
- ETA Telegram untuk ketiga Windows Server tersebut menjadi 45 menit secara default.
- Password pada log kegagalan Telegram disensor.

## Environment opsional

Tidak ada environment baru yang wajib diisi. Default produksi:

```env
RDP_SERVER_TARGET_MINUTES=25 # Revision 67 caps modern Server at 25
RDP_REINSTALL_MAX_TIMEOUT_MS=2700000
RDP_REINSTALL_ACTIVE_GRACE_MS=1800000
RDP_REINSTALL_ABSOLUTE_MAX_TIMEOUT_MS=4500000
```

## Verifikasi lokal

- Pemeriksaan sintaks seluruh 198 file JavaScript.
- Resolver WIM disimulasikan untuk Server 2019 retail, Server 2022 Evaluation, dan Server 2025 Evaluation.
- Telemetry error image selection diuji melalui koneksi SSH mock.
- Regression test paid-provider queue, AutoGoPay 1 detik, atomic payment claim, dan webhook tetap lulus.

Pengujian instalasi Windows nyata tetap harus dilakukan pada provider produksi karena sandbox tidak memiliki akses ke droplet/provider dan boot Windows sesungguhnya.
