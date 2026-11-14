# 📡 Spesifikasi Kontrak API (API Contract Specification)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Versi: 2.2.0-validated | Phase 1 — Pre-Phase 2 Design Validation*

---

## 1. Standar & Konvensi Global

* **Base URL**: `https://beasiswa.ikaupi.org/api` (atau root URL Netlify deployment).
* **Format Request & Response**: `application/json; charset=utf-8`.
* **Format Timestamp**: ISO 8601 (`YYYY-MM-DDTHH:mm:ss+07:00` / UTC).
* **Format Mata Uang**: Seluruh nilai nominal dinyatakan dalam integer Rupiah murni tanpa desimal (contoh: `500000` untuk Rp 500.000).
* **Header Autentikasi**: `Authorization: Bearer <session_token>`.
* **Standard Response Envelope**:
  ```json
  {
    "success": true,
    "data": {},
    "message": "Operasi berhasil"
  }
  ```
* **Standard Error Envelope**:
  ```json
  {
    "success": false,
    "error": "ERROR_CODE",
    "message": "Pesan deskripsi kesalahan dalam Bahasa Indonesia",
    "details": []
  }
  ```

---

## 2. Modul Autentikasi & Klaim Akun Aman

### 2.1 Tukar Google ID Token ke Sesi Internal & Auto-Claim Aman
* **HTTP Method**: `POST`
* **Path**: `/api/auth/google`
* **Autentikasi**: Publik (Tidak memerlukan token sesi)
* **Request Body**:
  ```json
  {
    "id_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6..."
  }
  ```
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "session_token": "eyJhbGciOiJIUzI1NiIsInR5cCI...",
      "expires_at": "2026-11-14T22:45:00+07:00",
      "user": {
        "id": "USR-88219",
        "email": "ahmad.fauzi@gmail.com",
        "full_name": "Ahmad Fauzi Rahman",
        "avatar_url": "https://lh3.googleusercontent.com/a/...",
        "roles": ["donor"]
      },
      "guest_donations_claimed": 3
    }
  }
  ```
* **Catatan Logika Bisnis**: Backend memverifikasi Google signature, audience, dan parameter `email_verified == true`. Hanya jika email terbukti sah milik user, backend menautkan entitas `donors` berstatus `UNCLAIMED` yang memiliki email identik ke `users.id` baru.

---

## 3. Modul Publik (Public Portal Endpoints)

### 3.1 Daftar Program Beasiswa Aktif
* **HTTP Method**: `GET`
* **Path**: `/api/public/programs`
* **Autentikasi**: Publik
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": [
      {
        "id": "PRG-001",
        "code": "BEASISWA-UKT-2026",
        "title": "Bantuan UKT Mahasiswa Berprestasi 2026",
        "slug": "bantuan-ukt-mahasiswa-berprestasi-2026",
        "category": "UKT_DHUAFA",
        "target_amount": 100000000,
        "collected_amount": 45500000,
        "percentage": 45.5,
        "is_active": true
      }
    ]
  }
  ```

### 3.2 Statistik Agregat Donasi Publik (Strictly Verified Only)
* **HTTP Method**: `GET`
* **Path**: `/api/public/stats`
* **Autentikasi**: Publik (Zero-PII)
* **Prinsip Agregasi**: Hanya menjumlahkan dana dari mutasi bank berstatus `VERIFIED` atau pembayaran gateway `SUCCESS`, dikurangi transaksi `REFUNDED`. Transaksi `UNVERIFIED` atau `NEEDS_REVIEW` tidak dimasukkan ke dalam total dana terkumpul.
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "total_accumulated_donations": 450000000,
      "donations_today": 3500000,
      "total_incoming_transactions": 842,
      "active_scholarship_students": 120,
      "donations_by_bank": {
        "BRI": 120000000,
        "JAGO": 45000000,
        "BCA": 150000000,
        "MANDIRI": 80000000,
        "BNI": 35000000,
        "BSI": 20000000
      },
      "verified_ratio": "810 / 842"
    }
  }
  ```

---

## 4. Modul Donasi & Pembayaran

### 4.1 Pembuatan Pesanan Donasi (Checkout)
* **HTTP Method**: `POST`
* **Path**: `/api/donations`
* **Autentikasi**: Opsional (Mendukung Guest maupun Member)
* **Request Body**:
  ```json
  {
    "program_id": "PRG-001",
    "amount": 250000,
    "donor_name": "Ahmad Fauzi",
    "donor_email": "ahmad.fauzi@gmail.com",
    "donor_phone": "081234567890",
    "is_alumni": true,
    "alumni_faculty": "FPMIPA",
    "alumni_graduation_year": "2020",
    "is_anonymous": false,
    "message_doa": "Semoga bermanfaat untuk beasiswa UPI."
  }
  ```
* **Success Response (HTTP 201 Created)**:
  ```json
  {
    "success": true,
    "data": {
      "donation_id": "DON-202611-0089",
      "program_title": "Bantuan UKT Mahasiswa Berprestasi 2026",
      "target_amount": 250000,
      "status": "PENDING",
      "created_at": "2026-11-14T14:50:00+07:00"
    }
  }
  ```

### 4.2 Inisiasi Pembayaran (Manual Transfer / Payment Gateway)
* **HTTP Method**: `POST`
* **Path**: `/api/donations/:id/pay`
* **Request Body (Manual Transfer dengan Kode Unik Heuristik)**:
  ```json
  {
    "method_type": "MANUAL_BANK_TRANSFER",
    "channel_code": "BRI"
  }
  ```
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "payment_id": "PAY-202611-0089-01",
      "method_type": "MANUAL_BANK_TRANSFER",
      "channel_code": "BRI",
      "bank_name": "Bank Rakyat Indonesia (BRI)",
      "account_number": "0012-01-000123-50-8",
      "account_holder": "Pengelola Beasiswa IKA UPI",
      "base_amount": 250000,
      "unique_code": 342,
      "total_amount_to_transfer": 250342,
      "expires_at": "2026-11-15T14:50:00+07:00",
      "instruction": "Transfer tepat Rp 250.342 sebelum batas waktu berakhir. Kode 342 digunakan untuk verifikasi multi-atribut otomatis sistem."
    }
  }
  ```

### 4.3 Webhook Callback Payment Gateway (Termasuk Refund)
* **HTTP Method**: `POST`
* **Path**: `/api/payments/webhook`
* **Header Wajib**: `X-Gateway-Signature: <HMAC_SHA512_HASH>`
* **Request Body (Status Settlement / Refund)**:
  ```json
  {
    "order_id": "PAY-202611-0089-02",
    "transaction_status": "settlement",
    "gross_amount": "250000.00",
    "signature_key": "..."
  }
  ```
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "message": "Webhook verified and processed"
  }
  ```

---

## 5. Modul Rekonsiliasi & Manajemen (Management Portal)

### 5.1 Rekonsiliasi Multi-Atribut Otomatis (Batch Trigger)
* **HTTP Method**: `POST`
* **Path**: `/api/management/reconciliation/auto-match`
* **Autentikasi**: Wajib
* **Required Role**: `treasurer` atau `admin`
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "scanned_mutations": 14,
      "auto_matched_count": 11,
      "ambiguous_count": 2,
      "manual_review_count": 1
    }
  }
  ```

### 5.2 Pencocokan Kasus Ambigu (Ambiguous Resolution)
* **HTTP Method**: `POST`
* **Path**: `/api/management/reconciliation/resolve-ambiguous`
* **Autentikasi**: Wajib
* **Required Role**: `treasurer` atau `admin`
* **Request Body**:
  ```json
  {
    "transaction_id": "BRI-20261114-002",
    "selected_payment_id": "PAY-202611-0091-01",
    "decision_reason": "Bendahara mengonfirmasi mutasi cocok dengan donasi Ahmad Fauzi berdasarkan kecocokan nama pengirim di bukti transfer."
  }
  ```
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "transaction_id": "BRI-20261114-002",
      "payment_id": "PAY-202611-0091-01",
      "donation_id": "DON-202611-0091",
      "new_donation_status": "PAID",
      "new_verification_status": "VERIFIED"
    }
  }
  ```

---

## 6. Modul Analitik Eksekutif (Executive Portal)

### 6.1 Ringkasan Metrik Finansial Eksekutif
* **HTTP Method**: `GET`
* **Path**: `/api/executive/analytics`
* **Autentikasi**: Wajib
* **Required Role**: `executive`, `treasurer`, atau `admin`
* **Aturan Agregasi**: Hanya menyajikan transaksi yang berstatus `VERIFIED` atau `PAID`. Menampilkan rasio rekonsiliasi kas dan sebaran kontribusi alumni vs publik.
* **Success Response (HTTP 200 OK)**:
  ```json
  {
    "success": true,
    "data": {
      "kpi": {
        "total_verified_collected": 450000000,
        "total_unverified_pending": 8500000,
        "reconciliation_rate": 98.1,
        "annual_target_pacing_percentage": 68.0
      },
      "demographics": {
        "alumni_ratio": 72.4,
        "general_ratio": 27.6
      }
    }
  }
  ```
