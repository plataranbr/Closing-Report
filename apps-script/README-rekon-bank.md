# Pasang "Rekon Bank" (Closing Checklist)

Menu baru **Rekon Bank** membandingkan saldo akun bank di TB (yang sudah di-upload per unit) dengan saldo akhir bulan di RK Treasury, per rekening. Semua hitungan di server Apps Script. Halaman web hanya menerima **selisih (TB dikurangi RK) dan status**, tidak pernah saldo. Nomor rekening hanya tampil 4 digit terakhir.

Status per rekening:
- **SAMA**: selisih paling banyak Rp1.
- **BELUM SAMA**: selisih lebih dari Rp1.
- **RK BELUM LENGKAP**: saldo RK belum saldo akhir bulan (Final belum TRUE). Selisih tetap tampil, tapi sementara.
- **TIDAK ADA DI RK** / **TIDAK ADA DI TB**: pasangan tidak ketemu. Selisih tidak ditampilkan supaya saldo tidak terbaca.
- **TB BELUM DI-UPLOAD**: unit punya rekening di RK tapi TB periode itu belum di-upload.

Rekon memakai TB terakhir yang di-upload untuk periode itu. Kalau TB di-upload sebelum semua jurnal bank selesai, hasilnya ikut TB itu; upload ulang TB final lalu tekan **Hitung ulang**.

## 1. Tab saldo RK di Sheet Cashflow
Sheet "Cashflow Treasury PBR", tab `Saldo_Rekening_Bulanan`, satu baris per rekening per bulan:

| Kolom | Isi |
|---|---|
| Bulan | `yyyy-MM` (teks), misalnya `2026-11` |
| Unit | kode unit seperti di Closing (PLD, TSD, ...) |
| Bank | BCA, BNI, BRI, MDR, DKI, BSI, CIMB, PANIN, BTN |
| Rekening | seperti kolom Sheet di RK_Cek, misalnya `062` atau `2894 PLSMM` |
| Saldo_Akhir | saldo RK di akhir bulan (atau saldo terakhir kalau bulan belum selesai) |
| Selisih_RK | selisih internal RK (saldo hitung vs saldo file), boleh kosong |
| Tanggal_Terakhir | tanggal transaksi RK terakhir |
| Final | TRUE kalau sudah saldo akhir bulan |
| Sumber | catatan asal data |
| Diperbarui | waktu baris ditulis |

Diisi dari `RK_Cek.csv` (RingkasRK). Bulan berjalan: Saldo_Akhir = Ending_File (atau Saldo_Hitung kalau kosong), Final FALSE. Bulan sebelumnya: Saldo_Awal bulan berjalan = saldo akhir bulan sebelumnya, Final TRUE.

## 2. Tambah file RekonBank.gs
Di editor Apps Script Closing: **File > + > Script**, beri nama `RekonBank`, tempel seluruh isi `apps-script/RekonBank.gs`.

## 3. Sambungkan ke doPost
Di `switch (req.action)` pada doPost, sesudah pengecekan login (authGuard), tambah:

```js
case 'rekonBank': return out(rekonBank_(req, user));
```

Semua user yang login boleh memakai menu ini.

## 4. Beri izin membaca Sheet Cashflow
Di editor pilih fungsi `rekonBankCekAkses`, tekan **Run**, setujui izin. Log harus menulis "OK: ... baris RK terbaca". Script ini berjalan sebagai pemilik Sheet Checklist, jadi akun itu harus bisa membuka Sheet Cashflow.

## 5. Deploy, lalu merge
**Deploy > Manage deployments > edit deployment yang aktif > Version: New version > Deploy.** Jangan buat deployment baru. Setelah itu merge PR.

## 6. Kalau ada akun yang tidak terpasang otomatis
Pasangan dicari otomatis dari bank + akhiran nomor rekening di nama akun TB. Akun yang namanya tanpa nomor (misalnya "TPI - BCA") dipasangkan kalau di unit itu hanya ada satu rekening bank tersebut.

Untuk sisanya, jalankan `rekonBankSetup()` sekali (membuat tab `Map_Bank_Rekening` di Sheet Checklist), lalu isi:

| Unit | COA | Bank | Rekening | Catatan |
|---|---|---|---|---|
| PATIO | 1110-11021 | BCA | 153 | contoh |
| PKJ | 1110-11013 | BCA | ABAIKAN | tidak direkon |

`ABAIKAN` membuat akun itu tidak ikut rekon.

## Tes
1. Buka menu **Rekon Bank**, pilih periode 2026-11, tekan **Hitung rekon bank**.
2. Pastikan tabel hanya berisi selisih dan status, tanpa saldo.
3. Kalau muncul "Server belum dipasang untuk rekon bank", langkah 3 atau 5 belum jalan.
4. Kalau muncul "Saldo RK bulan ... belum ada", tab di langkah 1 belum terisi untuk bulan itu.
