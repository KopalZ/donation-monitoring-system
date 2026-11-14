# 🛡️ Tinjauan Keamanan & Privasi Sistem (Security Review)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Versi: 2.2.0-validated | Phase 1 — Pre-Phase 2 Design Validation*

---

## 1. Ikhtisar Penilaian Keamanan Sistem

Tinjauan ini mengevaluasi postur keamanan sistem saat ini dan mengidentifikasi langkah perbaikan (*hardening*) sebelum platform dibuka untuk melayani transaksi publik berskala besar.

| Parameter Evaluasi | Status Saat Ini | Tingkat Risiko | Rekomendasi Mitigasi |
|---|:---:|:---:|---|
| **Hardcoded Personal Email** | Ditemukan di Config/README | Rendah | Pindahkan ke Script Properties / Environment Variable |
| **Kredensial & Secrets** | Aman (Fail-Closed) | Rendah | Pertahankan pola fail-closed, rotasi berkala |
| **Shared-Secret Authentication** | Rentan | Sedang | Migrasi ke Google Sign-In + JWT Session |
| **Penyimpanan di LocalStorage** | Rentan XSS | Sedang | Ganti dengan HttpOnly Secure Cookie |
| **Klaim Akun Tamu (Guest Claim)** | Rawan Spoofing jika Naif | Tinggi | Wajib verifikasi kriptografis Google ID Token (`email_verified: true`) |
| **Tabrakan Kode Unik Transfer** | Rentan jika Kode Tunggal | Sedang | Wajib verifikasi multi-atribut (Nominal + Waktu + Kanal + Identitas) |
| **Paparan Data Pribadi (PII)** | Terproteksi Baik | Rendah | Pertahankan penyamaran rekening & flag anonimitas |
| **Validasi & Integritas Webhook** | Terlindungi | Rendah | Tambahkan HMAC SHA512 Signature untuk Payment Gateway |
| **Pencegahan Transaksi Ganda** | Sangat Kuat | Sangat Rendah| Pertahankan deduplikasi 2 lapis |
| **Validasi Input Pengguna** | Kuat | Rendah | Pertahankan sanitasi angka dan panjang karakter |
| **Otorisasi Sisi Server** | Belum Ada RBAC | Tinggi | Wajib implementasi RBAC server-side sebelum live multi-user |

---

## 2. Analisis Mendalam Risiko & Solusi Mitigasi

### 2.1 Analisis Tabrakan Kode Unik & Birthday Paradox
* **Analisis Celah Matematis**:
  Kode unik 3 digit integer $c \in [1, 999]$ menyediakan **tepat 999 permutasi unik**.
  Berdasarkan aproksimasi Birthday Problem:
  $$P(\text{collision}) \approx 1 - e^{-\frac{k(k-1)}{2N}}$$
  Untuk $N = 999$:
  - Probabilitas tabrakan mencapai **$\ge 50\%$ saat terdapat 38 transaksi** dengan nominal pokok yang sama dalam jendela waktu yang bersamaan.
  - Probabilitas tabrakan mencapai **$\ge 10\%$ saat terdapat hanya 15 transaksi** dengan nominal pokok yang sama.
* **Risiko Tabrakan Lintas-Nominal (*Cross-Nominal Collision*)**:
  Tabrakan tidak hanya terbatas pada donasi bernominal pokok sama. Dua donasi dengan nominal pokok berbeda dapat menghasilkan total tagihan yang identik (contoh: Donasi A Rp 100.000 + kode 250 = Rp 100.250; Donasi B Rp 100.200 + kode 050 = Rp 100.250).
* **Solusi Pengamanan**:
  - Kode unik tidak diperlakukan sebagai kunci identitas unik (*unique identifier*), melainkan sebagai atribut pembantu dalam algoritma pencocokan multi-atribut.
  - **Tiga Zona Keputusan Rekonsiliasi**:
    1. `AUTO_MATCH` hanya dieksekusi jika skor keyakinan $S \ge 0.95$ dan **hanya ada satu kandidat pembayaran tunggal**.
    2. Jika terjadi tabrakan kode unik (terdapat $\ge 2$ kandidat dengan nominal identik), transaksi **otomatis dialihkan ke zona `AMBIGUOUS_MATCH`**.
    3. Dana tidak akan dikreditkan ke reservasi donasi mana pun sampai Bendahara memvalidasi bukti transfer manual.

### 2.2 Risiko Keamanan Penggabungan Akun Tamu (*Guest Claiming Spoofing*)
* **Analisis Celah**: Pada sistem donasi publik, siapa pun dapat memasukkan alamat email orang lain (misal: `rektor@upi.edu`, `alumni_sukses@gmail.com`). Jika platform secara otomatis menggabungkan riwayat donasi masa lalu hanya berdasarkan kecocokan teks string email formulir, maka:
  1. Donatur palsu dapat mengklaim donasi yang bukan miliknya.
  2. Donatur palsu dapat melihat riwayat nominal dan program donasi milik korban (pelanggaran privasi finansial).
* **Solusi Pengamanan**:
  - Sistem **DILARANG KERAS** melakukan *account linking* otomatis hanya berdasarkan kesamaan string email formulir donasi tamu.
  - Penautan akun ke entitas `donors` **HANYA DAPAT DILAKUKAN** setelah pengguna membuktikan kepemilikan email secara kriptografis:
    - Melalui **Google ID Token** yang ditandatangani oleh Google OAuth Server, di mana payload memuat klaim `email_verified == true`.
    - Untuk donatur tanpa akun Google: Melalui **Magic Link satu kali pakai** berumur 15 menit dengan token hash kriptografis yang dikirimkan langsung ke kotak masuk email terkait.

### 2.3 Hardcoded Personal Email
* **Temuan**: Alamat email pengembang lama `[REDACTED_DEVELOPER_EMAIL]` sempat ditemukan tertulis secara eksplisit (*hardcoded*) pada lokasi kode bawaan:
  1. `apps-script/Config.gs` (baris 185) sebagai fallback default `MANAGEMENT_EMAILS`.
  2. `README.md` (baris 247) dalam teks panduan.
  3. `dist/apps-script/Code.gs` (baris 212) dalam bundel lama.
  4. `tests/test_full_pipeline.js` (baris 225) pada pengujian integrasi.
* **Mitigasi**:
  - Nilai default di kode sumber dikosongkan (`''`) sebagai kebijakan fail-safe mandatory Script Properties.
  - Alamat email penerima asli dikonfigurasi secara eksklusif melalui *Script Properties (`MANAGEMENT_EMAILS`)*.

### 2.4 Transisi dari Shared-Secret ke Google Sign-In & RBAC
* **Kelemahan Model Lama**: Menggunakan satu kunci bersama (`DASHBOARD_SECRET`) di `localStorage`, rentan terhadap pencurian via XSS.
* **Solusi Arsitektur Baru**:
  - Mengadopsi Google Identity Services (GIS) untuk autentikasi personal berbasis akun Google.
  - Penyimpanan sesi di peramban dialihkan ke **`HttpOnly; Secure; SameSite=Strict` Cookies**.
  - Otorisasi terpusat di server (*Server-side RBAC*) dengan penolakan ketat (*fail-closed*) terhadap email yang tidak terdaftar di basis data pengelola.

### 2.5 Integritas Webhook Payment Gateway
* Seluruh notifikasi callback dari penyedia gerbang pembayaran (Midtrans/Xendit) diverifikasi keasliannya menggunakan tanda tangan digital berbasis hash (*HMAC SHA512*) yang dihitung dari kombinasi `order_id + status_code + gross_amount + server_key`.
* Panggilan webhook dengan tanda tangan tidak valid langsung ditolak dengan kode `HTTP 401 Unauthorized`.

### 2.6 Penanganan Transaksi Ganda (Idempotency)
* Mempertahankan deduplikasi 2 lapis yang telah terbukti 100% lulus uji:
  - Lapisan 1: Pengecekan persisten `source_message_id` (Gmail Message ID).
  - Lapisan 2: Pengecekan persisten `transaction_id`.
  - Mencegah *double-crediting* dan pengiriman notifikasi berulang.
