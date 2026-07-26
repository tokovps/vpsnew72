# Hotfix 3 — Password RDP dibuat oleh user

Baseline: `vpsnew28-final-rdp-hotfix2-exit2.zip`.

## Perubahan alur

1. Setelah user memilih versi Windows/Linux RDP, bot meminta user membuat password.
2. Password harus diketik dua kali dan harus sama persis.
3. Pesan Telegram yang berisi password dihapus secara best-effort.
4. Bot menyimpan satu nilai yang sudah dikonfirmasi sebelum invoice dibuat.
5. Orchestrator Windows dan Linux dilarang membuat, mengganti, atau meregenerasi password.
6. Nilai yang sama digunakan untuk Ubuntu bootstrap, Windows Setup/XRDP, validasi lokal, database, dan delivery.
7. Windows finalizer membuka lock akun Administrator sebelum verifikasi `LogonUser` dan sebelum credentials dikirim.
8. Delivery Windows menampilkan format username lokal (`.\Administrator`) untuk menghindari cached domain/account pada RDP client.

## Aturan password

- Minimal 12 karakter.
- Wajib huruf besar, huruf kecil, angka, dan simbol.
- Tidak boleh mengandung kata `Administrator`.
- Tidak boleh memakai spasi, quote, backtick, backslash, atau `$`.

## Batasan jujur

Hotfix ini telah lulus parser, lint, unit/regression tests, dan Render smoke test. Login GUI pada droplet berbayar tetap perlu diuji dengan satu order staging karena lingkungan build tidak memiliki token/billing provider pengguna.
