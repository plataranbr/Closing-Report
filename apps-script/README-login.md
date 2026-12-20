# Pasang login username + password (Closing Checklist)

Perubahan ini ada dua bagian: halaman web (`index.html`, otomatis ikut GitHub Pages saat PR di-merge) dan server Apps Script (`apps-script/Auth.gs`, ditempel manual). Code.gs lama tidak ada di repo, jadi sambungan ke `doPost` dilakukan manual (langkah 3).

## 1. Cadangkan dulu
Di editor Apps Script: buka **Deploy > Manage deployments**, catat versi yang aktif. Salin isi Code.gs ke tempat aman.

## 2. Tambah file Auth.gs
**File > + > Script**, beri nama `Auth`, tempel seluruh isi `apps-script/Auth.gs`. Jangan ubah Code.gs dulu.

## 3. Sambungkan ke doPost di Code.gs
Tepat setelah baris yang membaca body JSON di `doPost`, tambahkan:

```js
var authRes = authHandle(body);              // login, logout, ganti password, users
if (authRes) return authJson_(authRes);
var user;
try { user = authGuard(body); }               // cek token + peran
catch (err) { return authJson_({ ok: false, err: err.message }); }
```

Lalu di kode lama:
- Bagian yang mengurus action `users` dan `login` lama sudah tidak terpakai (authHandle menjawab lebih dulu). Boleh dihapus.
- Bagian yang mengecek token lama (dari login PIN) diganti dengan `user` di atas. Di mana kode lama memakai nama/peran dari token, pakai `user.name` dan `user.role`.
- Nama variabel body mungkin bukan `body` di Code.gs; sesuaikan.

## 4. Spreadsheet
Jika proyek Apps Script menempel di spreadsheet data, lewati. Jika berdiri sendiri: **Project Settings > Script Properties**, tambah `AUTH_SS_ID` = ID spreadsheet data.

## 5. Buat tab
Jalankan `authSetupSheets` sekali (setujui izin). Muncul tab `Auth_Users` dan `Auth_Sessions`.

## 6. Isi user dan password pertama
**Cara cepat:** jalankan `authImportFromUsers`. User aktif dari tab `Users` disalin ke `Auth_Users` (username = nama huruf kecil tanpa spasi, display_name = nama lama persis), diberi password sementara acak, dan daftar `username : password` muncul di **Log**. Bagikan ke masing-masing; semua wajib ganti password saat login pertama. Jangan hapus tab `Users` (getState masih membacanya); cukup kosongkan kolom PIN_Hash setelah semua lancar.

**Cara manual:**
Di `Auth_Users`, satu baris per orang:

| kolom | isi |
|---|---|
| username | huruf kecil tanpa spasi, misal `rini` |
| display_name | persis nama yang dulu muncul di dropdown, supaya riwayat log tetap nyambung |
| role | `ADMIN`, `BK`, `AR` atau `IA`. Boleh lebih dari satu, dipisah koma, misal `AR,BK` |
| active | `TRUE` |
| new_password | password sementara, minimal 8 karakter |

Kolom lain biarkan kosong. Lalu jalankan `authSetPasswordsFromSheet` dan lihat **Log**. Password di-hash, kolom new_password dikosongkan, dan tiap user wajib ganti password saat pertama masuk.

Catatan: riwayat versi Google Sheet tetap menyimpan password sementara yang pernah diketik. Karena itu password ini hanya sementara dan harus diganti di aplikasi.

## 7. Cek kecepatan
Jalankan `authBenchmark`. Jika lebih dari sekitar 2000 ms, turunkan `ITER` di Auth.gs (misal ke 1000). Password lama tetap bisa dipakai.

## 8. Deploy dan merge
1. **Deploy > Manage deployments > edit deployment yang aktif > Version: New version > Deploy.** Jangan buat deployment baru, karena alamat /exec di index.html harus tetap sama.
2. Segera merge PR ini (GitHub Pages ter-update dalam beberapa menit).

Antara langkah 1 dan 2 login sempat gagal beberapa menit. Semua user harus login ulang.

## 9. Tes
- Salah password 5 kali: akun terkunci 15 menit.
- Login tanpa "Ingat saya", tutup tab, buka lagi: diminta login.
- Login dengan "Ingat saya": tetap masuk sampai 30 hari.
- User non-ADMIN tidak bisa tutup periode atau hapus data (server menolak).
- Ganti password dari menu samping.

## 10. Bersihkan
Setelah semua lancar, hapus kolom PIN di sheet user lama.

## Fungsi lain untuk admin
- Reset password: isi lagi `new_password`, jalankan `authSetPasswordsFromSheet` (sesi lama user itu dicabut).
- Nonaktifkan user: `active` = `FALSE` (berlaku paling lambat 5 menit).
- Keluarkan user dari semua perangkat: isi USERNAME di `authRevokeUserFromEditor`, jalankan.
