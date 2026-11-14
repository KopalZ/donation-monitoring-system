# 📋 Spesifikasi Kebutuhan Produk (Product Requirements Document)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Versi: 2.2.0-validated | Phase 1 — Pre-Phase 2 Design Validation*

---

## 1. Latar Belakang & Profil Pengguna

### Target Audiens
1. **Alumni UPI**: Menyumbang untuk almamater, memiliki ikatan emosional dengan program beasiswa, dapat mencantumkan data alumni (Fakultas, Jurusan, Tahun Kelulusan) untuk pencatatan jejak alumni.
2. **Masyarakat Umum / Perusahaan**: Donatur simpatisan, mitra filantropi, dan perorangan yang ingin berdonasi secara fleksibel (cepat, anonim, atau menggunakan metode modern seperti QRIS).
3. **Pengelola Beasiswa (Internal IKA UPI)**:
   - **Admin IT**: Mengelola master data program, pengguna, dan konfigurasi sistem.
   - **Bendahara (Treasurer)**: Bertanggung jawab atas verifikasi finansial, rekonsiliasi mutasi bank, dan pencocokan dana masuk.
   - **Pimpinan (Executive / CEO)**: Memantau ketercapaian target donasi, tren arus kas, dan kesehatan operasional beasiswa secara *read-only*.

---

## 2. Kebutuhan Portal 1: Donor Portal

### 2.1 Eksplorasi Program Beasiswa
* **FR-DONOR-01 (Katalog Program)**: Donatur dapat melihat daftar program beasiswa aktif (contoh: *Beasiswa UKT Mahasiswa Dhuafa*, *Beasiswa Prestasi Akademik Ilkom*, *Dana Abadi Pendidikan IKA UPI*).
* **FR-DONOR-02 (Rincian Program)**: Menampilkan deskripsi program, target dana, dana terkumpul saat ini yang **hanya berasal dari transaksi berstatus verified**, persentase capaian (*progress bar*), batas waktu penghimpunan, dan daftar donatur terbaru.

### 2.2 Alur Donasi & Pembayaran
* **FR-DONOR-03 (Donasi Fleksibel - Guest & Member)**: Donatur dapat menyumbang tanpa login (*guest donation*) atau dengan login akun Google.
* **FR-DONOR-04 (Dual-Channel Payment)**:
  - **Manual Bank Transfer**: Donatur dapat memilih transfer rekening bank (BRI, Bank Jago, BCA, Mandiri, BNI, BSI). Sistem menghasilkan **3 digit kode unik integer (1–999)** (contoh: nominal donasi Rp 100.000 menjadi Rp 100.342) dengan masa berlaku 24 jam sebagai salah satu atribut pencocokan mutasi.
  - **Payment Gateway**: Donatur dapat memilih pembayaran instan menggunakan QRIS, Virtual Account, atau E-Wallet yang otomatis terverifikasi via webhook berkriptografi HMAC SHA512.
* **FR-DONOR-05 (Identitas Alumni)**: Donatur dapat mencentang opsi "Saya Alumni UPI" dan mengisi Fakultas serta Tahun Kelulusan.
* **FR-DONOR-06 (Donasi Anonim)**: Donatur dapat mencentang "Sembunyikan nama saya dari daftar donatur publik". Nama donatur akan ditampilkan sebagai *Anonim* pada halaman publik, tetapi tetap tercatat di database privat organisasi.
* **FR-DONOR-07 (Pesan & Doa)**: Donatur dapat menyertakan pesan/doa (maksimal 200 karakter) yang ditampilkan pada dinding donasi program beasiswa.

### 2.3 Akun Donatur & Riwayat Donasi
* **FR-DONOR-08 (Google Sign-In Donatur)**: Donatur dapat masuk menggunakan akun Google (Google Identity Services) dengan 1 klik.
* **FR-DONOR-09 (Klaim Riwayat Donasi Tamu Aman / Verified Claim)**:
  - Penggabungan riwayat donasi masa lalu **DILARANG KERAS** dilakukan hanya berdasarkan kesamaan teks input email donatur untuk mencegah serangan *identity spoofing*.
  - Donatur **wajib membuktikan kepemilikan email secara kriptografis** melalui Google ID Token yang terverifikasi (`email_verified == true`) atau tautan verifikasi satu kali (*magic link*) yang dikirimkan ke inbox email terkait.
* **FR-DONOR-10 (Bukti Donasi Digital / E-Receipt)**: Donatur dapat mengunduh atau mencetak tanda terima donasi resmi berformat PDF/HTML yang memuat nomor tanda terima resmi, tanggal, nominal, dan nama program beasiswa.

### 2.4 Validasi Bukti Pembayaran Berdasarkan Kanal (Payment Evidence)
* **FR-PAY-01 (Kanal Transfer Bank Manual)**:
  - Bukti sah adalah mutasi rekening koran/email resmi bank yang berhasil dicocokkan oleh mesin rekonsiliasi multi-atribut (`AUTO_MATCH`) atau disahkan manual oleh Bendahara (`MANUAL_MATCH`).
* **FR-PAY-02 (Kanal Payment Gateway)**:
  - Bukti sah adalah payload callback webhook bertanda tangan kriptografis valid (`HMAC SHA512`) dengan status transaksi `settlement` atau `capture`.
* **FR-PAY-03 (Transaksi Tanpa Bukti / Pending)**:
  - Reservasi donasi yang baru dibuat berstatus `PENDING` dan belum memiliki mutasi pendukung **dilarang dimasukkan** ke perhitungan kas masuk.
* **FR-PAY-04 (Penanganan Refund & Transaksi Gagal)**:
  - Transaksi dengan status `FAILED`, `EXPIRED`, atau `REFUNDED` secara otomatis mengurangi atau tidak dimasukkan ke dalam metrik kas donasi resmi.
* **FR-PAY-05 (Mutasi Langsung Tanpa Reservasi)**:
  - Dana yang ditransfer donatur langsung ke rekening tanpa membuat pesanan di web tetap dapat disahkan oleh Bendahara sebagai donasi langsung (`matched_payment_id = NULL`, `verification_status = VERIFIED`) tanpa menyebabkan duplikasi data.

---

## 3. Kebutuhan Portal 2: Management Portal

### 3.1 Autentikasi & Kontrol Akses
* **FR-MGMT-01 (Google Sign-In Pengelola)**: Pengelola wajib login menggunakan Google Sign-In.
* **FR-MGMT-02 (Otorisasi Terpusat Sisi Server)**: Backend memverifikasi Google ID Token dan mencocokkan email dengan daftar pengelola di database. Pengguna Google acak yang tidak terdaftar otomatis ditolak aksesnya (HTTP 403 Forbidden).
* **FR-MGMT-03 (Pemisahan Peran Admin vs Treasurer)**:
  - **Admin**: Hak penuh mengelola program beasiswa, mengelola daftar pengguna dan role, mengonfigurasi pengaturan sistem, dan melihat audit log.
  - **Treasurer (Bendahara)**: Hak khusus finansial untuk memverifikasi/menolak mutasi bank, melakukan pencocokan transfer manual, dan mengunduh laporan keuangan.

### 3.2 Operasional Transaksi & Rekonsiliasi Multi-Atribut
* **FR-MGMT-04 (Buku Besar Mutasi Bank)**: Menampilkan seluruh transaksi yang terdeteksi dari email notifikasi 6 bank dan webhook dengan status `UNVERIFIED`, `VERIFIED`, `NEEDS_REVIEW`, dan `REJECTED`.
* **FR-MGMT-05 (Sistem Rekonsiliasi Tiga Zona / Decision Tiers)**:
  - **Auto-Match Tier ($S \ge 0.95$ & $|\text{Kandidat}| = 1$)**: Transaksi yang memenuhi 4 kriteria (nominal eksak, jendela waktu < 24 jam, kanal bank sama, kandidat tunggal) otomatis disahkan tanpa intervensi manusia.
  - **Ambiguous-Match Tier ($0.60 \le S < 0.95$ atau Tabrakan Kandidat $\ge 2$)**: Transaksi dengan tabrakan nominal atau donatur lupa transfer kode unik disajikan ke antrean Bendahara lengkap dengan rekomendasi kandidat donasi untuk konfirmasi 1-klik. **Dilarang disahkan otomatis**.
  - **Manual-Review Tier ($S < 0.60$ / Mutasi Tanpa Reservasi)**: Mutasi langsung tanpa pesanan donasi diarahkan ke investigasi bendahara.
* **FR-MGMT-06 (Manajemen Program Beasiswa)**: Admin dapat membuat, memperbarui informasi, mengubah status aktif/tutup, dan mengatur target nominal program beasiswa.
* **FR-MGMT-07 (Ekspor Laporan Keuangan)**: Menyediakan ekspor data transaksi dan buku besar ke format CSV/Excel dengan filter rentang tanggal, status verifikasi, dan perbankan.

---

## 4. Kebutuhan Portal 3: Executive Portal

### 4.1 Pemantauan Kinerja Finansial (Read-Only)
* **FR-EXEC-01 (Akses Terbatas Peran Executive)**: Hanya pimpinan organisasi (Ketua, CEO, Dewan Pengawas) yang memiliki role `Executive` yang dapat mengakses portal ini.
* **FR-EXEC-02 (Antarmuka Read-Only Murni)**: Tidak ada tombol verifikasi, ubah data, atau hapus data pada Executive Portal untuk menghindari risiko kesalahan operasional.
* **FR-EXEC-03 (Dashboard KPI Eksekutif Berbasis Transaksi Terverifikasi Sah)**:
  - **Aturan Agregasi Finansial**: Metrik total akumulasi donasi dan kas masuk hari ini **HANYA** menghitung transaksi yang memenuhi kriteria *verified* (pembayaran gateway `SUCCESS` / mutasi bank `VERIFIED`). Seluruh transaksi `UNVERIFIED`, `NEEDS_REVIEW`, `REJECTED`, atau `FAILED` mutlak diabaikan dari perhitungan kas sah.
  - Akumulasi total donasi terkumpul (all-time & year-to-date).
  - Rasio audit kas (*Audit Completion Rate* = `VERIFIED / TOTAL`).
  - Distribusi perolehan dana per bank dan per program beasiswa.
  - Komposisi donatur: Alumni UPI vs Masyarakat Umum.
* **FR-EXEC-04 (Target Pacing & Analitik Tren)**: Visualisasi grafik tren penghimpunan dana terhadap target tahunan organisasi dan perkiraan kebutuhan penyaluran beasiswa mahasiswa.

---

## 5. Kebutuhan Mutu Data & Evaluasi Parser 6 Bank (Data Quality)

* **FR-DATA-01 (Koleksi Aman Fixture Email Riil)**:
  - Seluruh pengumpulan contoh email transaksi nyata dari pengelola **wajib mengikuti SOP Sanitasi Data** (`tests/sample_bank_emails/real/README_SANITASI.md`).
  - Nama pribadi diganti menjadi `[NAMA_DONATUR]`, nomor rekening disamarkan, dan baris saldo akhir rekening **wajib dihapus total**.
* **FR-DATA-02 (Pemisahan Dataset Sintetis vs Riil)**:
  - Folder `tests/sample_bank_emails/synthetic/` khusus menampung data pengujian otomatis (CI/CD test).
  - Folder `tests/sample_bank_emails/real/` khusus menampung contoh nyata teredaksi untuk verifikasi akurasi parser.
* **FR-DATA-03 (Matriks Evaluasi Kesiapan Parser)**:
  - Parser perbankan **DILARANG** berstatus `VERIFIED` sebelum memiliki minimal 1 fixture riil teredaksi pada folder `real/` yang lulus uji coba eksekusi parser tanpa galat nominal atau tanggal.
  - Status kesiapan default untuk seluruh bank yang belum diuji dengan email riil adalah `EXPERIMENTAL`.
