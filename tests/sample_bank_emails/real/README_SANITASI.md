# 🔒 Panduan Sanitasi Email Transaksi Asli (BRI & Bank Jago)

> **PENTING UNTUK KEAMANAN DAN PRIVASI:**  
> Sebelum Anda menempelkan teks email asli dari **BRI** atau **Bank Jago** ke dalam folder ini untuk diuji oleh sistem, pastikan seluruh data pribadi dan informasi sensitif telah disamarkan (*sanitized*).

---

## 1. Aturan Penyamaran Informasi Sensitif

Salin email asli dari aplikasi atau kotak masuk Gmail Anda, kemudian lakukan penyamaran pada bagian-bagian berikut:

| Jenis Data | Data Asli (Contoh) | Ganti Menjadi |
|---|---|---|
| **Nama Pribadi / Donatur** | Ahmad Fauzi Rahman | `[NAMA_DONATUR]` atau `Fulan` |
| **Nomor Rekening** | `0012-01-098765-50-2` | `0012-01-****-50-2` (Pertahankan 4 digit depan & belakang) |
| **Nomor HP / Email Donatur** | `081234567890` / `ahmad@gmail.com` | `[NO_HP_DISAMARKAN]` / `donatur@example.com` |
| **Saldo Akhir Rekening** | `Rp 45.230.100,00` | **Hapus baris ini seluruhnya** |
| **Nominal Transaksi** | `Rp 50.000` | **Pertahankan nilai aslinya** (agar parser dapat diuji akurasinya) |
| **Waktu / Tanggal Transaksi**| `10/11/2026 14:15 WIB` | **Pertahankan format aslinya** |
| **ID / Nomor Referensi** | `TRX-99281726` | **Pertahankan format strukturnya** |

---

## 2. Cara Menambahkan Sampel Riil

1. **Untuk Bank Jago**:
   - Transaksi Uang Masuk (CREDIT): Simpan di `tests/sample_bank_emails/real/jago_credit_real.txt`.
   - Transaksi Uang Keluar (DEBIT): Simpan di `tests/sample_bank_emails/real/jago_debit_real.txt`.
2. **Untuk BRI**:
   - Transaksi Uang Masuk (CREDIT): Simpan di `tests/sample_bank_emails/real/bri_credit_real.txt`.
   - Transaksi Uang Keluar (DEBIT): Simpan di `tests/sample_bank_emails/real/bri_debit_real.txt`.

---

## 3. Menjalankan Verifikasi Fixture Asli

Setelah Anda menaruh berkas di atas, jalankan verifikasi:
```powershell
node tests/verify_real_fixtures.js
```
Jika berkas ditemukan dan berhasil diparsing secara akurat serta dicocokkan, sistem akan mengizinkan status parser BRI atau Bank Jago beralih dari `EXPERIMENTAL` menjadi `VERIFIED`.

