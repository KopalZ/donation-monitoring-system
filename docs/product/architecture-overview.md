# 🏛️ Arsitektur Platform Beasiswa IKA UPI (Architecture Overview)
**Platform Donasi & Transparansi Beasiswa Alumni Universitas Pendidikan Indonesia**  
*Versi: 2.1.0-research | Phase 1 — Foundation & Architecture Readiness*

---

## 1. Visi & Tujuan Arsitektur

Platform ini dikembangkan dari purwarupa monitoring operasional menjadi platform donasi, transparansi, dan analitik riset rekayasa data yang melayani tiga kategori pemangku kepentingan (*stakeholders*) melalui tiga portal modular:

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                   THREE-PORTAL ECOSYSTEM                                 │
├────────────────────────────┬─────────────────────────────┬───────────────────────────────┤
│      1. DONOR PORTAL       │    2. MANAGEMENT PORTAL     │      3. EXECUTIVE PORTAL      │
│  (Masyarakat Umum & Alumni)│    (Admin IT & Bendahara)   │   (Pimpinan & Dewan Pengawas) │
│ • Eksplorasi Program       │ • Rekonsiliasi Multi-Atribut│ • Analitik Keuangan Eksekutif │
│ • Donasi Instan / Terdaftar│ • Penanganan Ambiguous Match│ • Pacing Capaian Beasiswa     │
│ • Pembayaran Dual-Channel  │ • Manajemen Program & Donatur│ • Transparansi Akuntabilitas  │
│ • Riwayat & E-Kwitansi     │ • Audit Trail & User RBAC   │ • Read-Only & Strictly        │
│ • Verified Account Claiming│ • Ekspor Laporan Finansial  │   Verified Aggregations Only  │
└────────────────────────────┴─────────────────────────────┴───────────────────────────────┘
```

---

## 2. Diagram Arsitektur Sistem Terintegrasi

```text
                                  CLIENT PORTALS (Web Browser)
      ┌────────────────────────┬─────────────────────────────┬────────────────────────┐
      │   Donor Portal (Web)   │   Management Portal (Web)   │ Executive Portal (Web) │
      │  (Public & Donor Auth) │     (Role: Admin/Treas)     │     (Role: Executive)  │
      └───────────┬────────────┴──────────────┬──────────────┴───────────┬────────────┘
                  │                           │                          │
                  │ Google ID Token (GIS)     │ Google ID Token (GIS)    │ HttpOnly Cookie
                  ▼                           ▼                          ▼
      ┌───────────────────────────────────────────────────────────────────────────────┐
      │                     NETLIFY API GATEWAY / REVERSE PROXY                       │
      │  • TLS Termination & CORS Policy                                              │
      │  • Route Dispatcher (/api/auth, /api/public, /api/donor, /api/mgmt, /api/exec)│
      │  • Rate Limiting & Header Security (CSP, HSTS, X-Frame-Options, nosniff)      │
      └───────────────────────────────────────┬───────────────────────────────────────┘
                                              │
                                              ▼
      ┌───────────────────────────────────────────────────────────────────────────────┐
      │                   BACKEND APPLICATION SERVERLESS LAYER                        │
      │                                                                               │
      │  ┌─────────────────────────┐  ┌─────────────────────────┐  ┌────────────────┐ │
      │  │   Auth & RBAC Service   │  │   Donation & Payment    │  │ Reconciliation │ │
      │  │ • Google Token Verifier │  │         Engine          │  │     Engine     │ │
      │  │ • Verified Claim Gate   │  │ • Unique Code Generator │  │ • Multi-Attribute│ │
      │  │ • JWT Session Signer    │  │ • Gateway HMAC Verifier │  │ • Auto/Ambiguous/│ │
      │  │ • Role Permission Guard │  │ • Dual-Channel Router   │  │   Manual Review│ │
      │  └─────────────────────────┘  └─────────────────────────┘  └────────────────┘ │
      │                                                                               │
      │  ┌──────────────────────────────────────────────────────────────────────────┐ │
      │  │               EXISTING BANK PIPELINE (REUSED & PRESERVED)                │ │
      │  │ • Gmail Polling (10 min timer)      • Normalization & Masking Engine     │ │
      │  │ • 6 Bank Modular Parsers            • 2-Tier Deduplication (Idempotency) │ │
      │  │ • Context Classifier (CR/DB/Fail)   • Processing Logs (Zero PII)         │ │
      │  └──────────────────────────────────────────────────────────────────────────┘ │
      └───────────────────────────────────────┬───────────────────────────────────────┘
                                              │
                                              ▼
      ┌───────────────────────────────────────────────────────────────────────────────┐
      │                         DATABASE & STORAGE TIER                               │
      │                                                                               │
      │  ┌───────────────────────┐ ┌─────────────────────────┐ ┌────────────────────┐ │
      │  │  Identity & Programs  │ │   Donations & Payments  │ │  Bank Ledger & Log │ │
      │  │ • users               │ │ • donations             │ │ • bank_transactions│ │
      │  │ • roles & user_roles  │ │ • payments              │ │ • processing_logs  │ │
      │  │ • donors              │ │ • payment_events        │ │ • daily_summary    │ │
      │  │ • scholarship_programs│ │ • claim_verifications   │ │ • audit_logs       │ │
      │  └───────────────────────┘ └─────────────────────────┘ └────────────────────┘ │
      │                                                                               │
      │  [SHORT-TERM / PHASE 1-3]: Google Sheets Multi-Tab RDB (Zero Infrastructure)   │
      │  [LONG-TERM / PHASE 4-6]:  PostgreSQL Relational Storage + Looker Studio BI   │
      └───────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Alur Transaksi & Integrasi Data

### Jalur A: Donasi dengan Pembayaran Otomatis (Payment Gateway)
1. Donatur memilih program beasiswa di *Donor Portal*, memasukkan nominal donasi dan identitas (atau mode anonim), lalu memilih metode payment gateway (QRIS / Virtual Account / E-Wallet).
2. Backend membuat record di `donations` (status `PENDING`) dan record di `payments` (status `INITIATED`).
3. Donatur menyelesaikan pembayaran.
4. Payment gateway mengirim callback POST ke `/api/payments/webhook`.
5. Backend memvalidasi tanda tangan digital (*HMAC SHA512 signature*).
6. Status payment diperbarui menjadi `SUCCESS`, donasi menjadi `PAID`, dan saldo `collected_amount` pada program beasiswa bertambah.

### Jalur B: Donasi Transfer Bank Manual & Rekonsiliasi Multi-Atribut
1. Donatur memilih transfer bank manual (BRI, Bank Jago, BCA, Mandiri, BNI, BSI).
2. Sistem menerbitkan **3 digit kode unik** (contoh: nominal donasi Rp 100.000 menjadi Rp 100.342) dengan batas waktu transfer 24 jam.
3. Donatur mentransfer dana ke rekening resmi IKA UPI.
4. Bank mengirim email notifikasi resmi ke Gmail beasiswa.
5. `scheduledEmailCheck` berjalan otomatis setiap 10 menit; parser membaca email, mengekstrak data mutasi, melakukan deduplikasi persisten, dan mencatatnya ke `bank_transactions`.
6. **Mesin Rekonsiliasi Multi-Atribut**:
   - Sistem menghitung skor keyakinan $S$ berbasis 4 parameter (Nominal, Waktu, Kanal Bank, dan Identitas).
   - **`AUTO_MATCH` ($S \ge 0.95$ & Kandidat $= 1$)**: Sistem otomatis menandai `payments.status = SUCCESS`, `donations.status = PAID`, dan `bank_transactions.verification_status = VERIFIED`.
   - **`AMBIGUOUS_MATCH` ($0.60 \le S < 0.95$ atau Tabrakan Kandidat)**: Transaksi disajikan ke antrean Bendahara dengan rekomendasi kandidat untuk konfirmasi 1-klik. Dana **TIDAK** disahkan otomatis.
   - **`MANUAL_REVIEW` ($S < 0.60$)**: Mutasi langsung tanpa pesanan donasi diarahkan ke antrean investigasi Bendahara (`NEEDS_REVIEW`).

---

## 4. Definisi Transaksi Terverifikasi pada Dashboard Eksekutif

Untuk menjamin keabsahan pelaporan keuangan publik dan analitik riset:
* Metrik **Total Donasi Terkumpul** pada dashboard **HANYA** menjumlahkan dana dari transaksi yang telah berstatus `VERIFIED` atau `PAID`.
* Transaksi yang masih berstatus `UNVERIFIED`, `NEEDS_REVIEW`, `REJECTED`, atau `FAILED` **secara mutlak dikeluarkan** dari agregat penerimaan resmi.
* Mutasi bank yang telah berstatus `matched_payment_id != null` dicegah dari penghitungan ganda (*double-counting*).

---

## 5. Pemisahan Lingkungan (TEST vs PRODUCTION)

| Aspek | Lingkungan TEST (Sandbox) | Lingkungan PRODUCTION |
|---|---|---|
| **Tujuan** | Uji coba fitur, simulasi transfer rekening pribadi, integrasi test | Operasional donasi beasiswa resmi IKA UPI |
| **Data Store** | Spreadsheet Sandbox / DB Test terpisah | Spreadsheet Resmi Organisasi / DB Produksi |
| **Kontrol Server** | Nilai `APP_ENV = TEST` (default) | Wajib diset eksplisit `APP_ENV = PRODUCTION` |
| **Fallback Guard** | **DILARANG**: Lingkungan TEST tidak memiliki fallback ke database produksi | Hanya dapat diaktifkan jika kredensial produksi lengkap |
| **Payment Gateway** | Sandbox Mode (API Test Key) | Production Mode (API Live Key terverifikasi) |

---

## 6. Evaluasi Arsitektur Penyimpanan: Google Sheets vs PostgreSQL

* **Jangka Pendek (Phase 1–3 / Riset & Purwarupa)**: Menggunakan Google Sheets multi-tab dengan pola abstraksi *Repository Pattern*. Memungkinkan iterasi cepat, biaya hosting nol, dan kemudahan audit manual oleh bendahara.
* **Jangka Panjang (Phase 4–6 / Skalabilitas Produksi)**: Migrasi persistensi ke PostgreSQL untuk menjamin integritas relasional (ACID), penanganan konkurensi tulis multi-pengguna yang tinggi (*row-level locking*), dan dukungan query analitik kompleks.
