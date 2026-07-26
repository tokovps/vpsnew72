# Revisi Pre-check Semua Windows RDP

Setelah user memilih region RDP, bot kini tidak langsung membuka daftar versi Windows.
Bot lebih dulu menjalankan pre-check seluruh OS yang aktif pada katalog.

## Pemeriksaan

- Token DigitalOcean harus aktif dan lolos health check.
- Region pilihan harus tersedia.
- Size DigitalOcean harus sama persis dengan CPU/RAM/SSD paket user.
- Image Ubuntu staging harus tersedia pada provider.
- Setiap versi Windows harus mempunyai mapping installer.
- Metadata ISO harus dapat di-resolve.
- URL ISO harus dapat dijangkau dan tidak mengembalikan HTML/JSON error.

## Tampilan user

- `✅` berarti provider, region, size, mapping installer, dan sumber ISO lolos saat diperiksa.
- `❌` tetap ditampilkan agar user mengetahui OS yang sedang tidak siap.
- Hanya nomor OS berstatus `✅` yang mempunyai tombol pilihan.
- Tombol **CEK ULANG SEMUA OS** memaksa pemeriksaan baru.
- Hasil disimpan sementara agar 500+ user tidak membanjiri API DigitalOcean dan sumber ISO.

Pre-check mengurangi kegagalan yang dapat diketahui sebelum pembayaran, tetapi tidak menjanjikan keberhasilan 100% karena gangguan jaringan/provider dapat terjadi setelah pengecekan.
