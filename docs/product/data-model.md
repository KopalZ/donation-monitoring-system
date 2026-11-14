# 🗄️ Desain Model Data & ERD (Data Model Specification)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Versi: 2.3.0-portfolio | Phase 1 — Pre-Phase 2 Design Validation*

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    donors ||--o{ donations : "places"
    scholarship_programs ||--o{ donations : "funded by"
    donations ||--o{ payments : "paid via attempts"
    payments ||--o{ payment_events : "generates"
    payments ||--o| bank_transactions : "reconciled with mutation"

    scholarship_programs {
        string id PK "PRG-UUID"
        string code UK "BEASISWA-UKT-2026"
        string title "Nama Program Beasiswa"
        string slug UK "bantuan-ukt-mahasiswa-2026"
        string description "Deskripsi program & kriteria"
        string category "UKT_DHUAFA | PRESTASI | DANA_ABADI | TUGAS_AKHIR"
        decimal target_amount "Target pendanaan dalam IDR"
        decimal collected_amount "Total terkumpul riil (strictly VERIFIED only)"
        date start_date
        date end_date
        boolean is_active "Status aktifasi program"
        timestamp created_at
    }

    donors {
        string id PK "DNR-UUID"
        string user_id FK "Nullable: ditautkan setelah verifikasi akun pada Phase 3"
        string full_name "Donor name"
        string email "Self-reported email"
        string phone "Donor phone"
        boolean is_alumni "Flag: true if alumni UPI"
        string alumni_faculty "FIP, FPIPS, FPBS, FPMIPA, FPTK, FPOK, FPEB, FPSD"
        string alumni_graduation_year "Tahun kelulusan"
        string student_id_number "NIM (opsional)"
        boolean is_anonymous "Flag: hide name in public"
        string claim_status "UNCLAIMED | CLAIMED | DISPUTED"
        timestamp created_at
        timestamp updated_at
    }

    donations {
        string id PK "DON-UUID"
        string donation_number UK "DON-202611-0001"
        string donor_id FK "donors.id"
        string program_id FK "scholarship_programs.id"
        decimal target_amount "Nominal donasi murni (IDR)"
        integer unique_code "Kode unik 3 digit (1-999) untuk transfer manual"
        decimal total_amount "target_amount + unique_code"
        string message_doa "Pesan doa untuk mahasiswa"
        boolean is_anonymous "Salinan flag anonim saat transaksi"
        string status "PENDING | PAID | PARTIAL | EXPIRED | CANCELLED | REFUNDED"
        timestamp created_at
        timestamp updated_at
    }

    payments {
        string id PK "PAY-UUID"
        string donation_id FK "donations.id"
        string payment_number UK "PAY-202611-0001-01"
        string method_type "MANUAL_BANK_TRANSFER | PAYMENT_GATEWAY"
        string channel_code "BCA | BRI | MANDIRI | BNI | BSI | JAGO | QRIS | VA_BCA | GOPAY"
        decimal amount "Nominal tagihan pembayaran"
        string status "INITIATED | PENDING | SUCCESS | FAILED | EXPIRED | REFUNDED"
        string external_reference_id "Gateway Transaction ID jika ada"
        string payment_instruction_url "Link instruksi pembayaran / QRIS URL"
        string reconciliation_decision "NONE | AUTO_MATCHED | AMBIGUOUS | MANUAL_RESOLVED"
        decimal match_confidence_score "0.00 to 1.00"
        timestamp expires_at "Batas waktu transfer (24 jam)"
        timestamp grace_period_expires_at "Batas waktu pencocokan mutasi (48 jam)"
        timestamp paid_at "Waktu dana diverifikasi masuk"
        timestamp refunded_at "Waktu pembayaran dikembalikan"
    }

    payment_events {
        string id PK "EVT-UUID"
        string payment_id FK "payments.id"
        string event_type "GATEWAY_WEBHOOK | MANUAL_MATCHED | EXPIRATION_TRIGGERED | REFUND_TRIGGERED"
        string raw_payload "JSON payload dari webhook atau log aksi"
        string status_result "SUCCESS | FAILED | IGNORED"
        timestamp created_at
    }

    bank_transactions {
        string transaction_id PK "ID transaksi bank / ref ID"
        string bank "BRI | JAGO | BCA | MANDIRI | BNI | BSI"
        timestamp transaction_date "Waktu transaksi bank"
        timestamp received_at "Waktu dicatat sistem"
        string transaction_type "CREDIT | DEBIT"
        decimal amount "Nominal mutasi (IDR)"
        string description "Berita acara mutasi bank"
        string account_alias "Nomor rekening tersamar (BCA-148***881)"
        string source "GMAIL_AUTO | WEBHOOK_SIMULATION | BANK_API"
        string verification_status "UNVERIFIED | VERIFIED | NEEDS_REVIEW | REJECTED"
        string processing_status "PROCESSED | DUPLICATE | FAILED | NEEDS_REVIEW"
        string source_message_id UK "Gmail Message ID"
        string matched_payment_id FK "Nullable, menautkan ke payments.id"
        string matching_tier "UNMATCHED | AUTO_MATCH | AMBIGUOUS_MATCH | MANUAL_MATCH"
    }

    audit_logs {
        string log_id PK "LOG-UUID"
        string actor_user_id "user_id atau 'SYSTEM'"
        timestamp timestamp "ISO 8601"
        string action "CREATE_DONATION | UPDATE_PAYMENT_STATUS | VERIFY_TRANSACTION | CANCEL_DONATION"
        string entity_type "donations | payments | scholarship_programs | donors | bank_transactions"
        string entity_id "ID entitas yang diubah"
        string reason "Alasan perubahan atau catatan intervensi"
        string before_state "Snapshot data sebelum perubahan (JSON)"
        string after_state "Snapshot data setelah perubahan (JSON)"
    }
```

> **Keputusan Desain Tab Phase 2**:  
> Tab `Users` dan `UserRoles` **ditunda ke Phase 3** saat Google Sign-In dan RBAC diimplementasikan secara aktif. Pada Phase 2, sistem mengelola **tepat 9 tab** di Google Sheets:
> - 4 Tab Eksisting (100% Intact): `Transactions`, `Bank Configuration`, `Daily Summary`, `Processing Logs`.
> - 5 Tab Baru Phase 2: `ScholarshipPrograms`, `Donors`, `Donations`, `Payments`, `AuditLogs`.

---

## 2. Siklus Hidup Status Transaksi (Payment Lifecycle & State Transitions)

Sistem memisahkan **tiga dimensi status** secara independen:
1. **Status Pembayaran (`payments.status`)**: Merefleksikan status instrumen penagihan (`INITIATED`, `PENDING`, `SUCCESS`, `FAILED`, `EXPIRED`, `REFUNDED`).
2. **Status Donasi (`donations.status`)**: Merefleksikan komitmen donasi (`PENDING`, `PAID`, `PARTIAL`, `EXPIRED`, `CANCELLED`, `REFUNDED`, `IN_DOUBT`).
3. **Status Verifikasi Mutasi Bank (`bank_transactions.verification_status`)**: Merefleksikan status fisik audit perbankan (`UNVERIFIED`, `VERIFIED`, `NEEDS_REVIEW`, `REJECTED`).

### Matriks Validasi Transisi Status (State Transition Validation Matrix)
Untuk mencegah perubahan status yang tidak sah atau regresi status secara sembarangan:

| Status Asal (`donations`) | Status Tujuan yang Diizinkan | Kondisi / Pemicu | Status Terlarang (Ditolak Error 400) |
|---|---|---|---|
| `PENDING` | `PAID` | Pembayaran terkait berubah menjadi `SUCCESS` | `REFUNDED`, `PARTIAL` tanpa bukti |
| `PENDING` | `CANCELLED` | Dibatalkan eksplisit oleh donatur atau kompensasi sistem | - |
| `PENDING` | `EXPIRED` | Melewati batas 24 jam + grace period 24 jam tanpa ada mutasi masuk | - |
| `PENDING` | `IN_DOUBT` | Kegagalan penulisan pembayaran dan kegagalan kompensasi (double failure) | - |
| `IN_DOUBT` | `CANCELLED` / `PAID` | Hasil investigasi dan rekonsiliasi manual pengurus | `PENDING`, `EXPIRED` |
| `PAID` | `REFUNDED` | Pengembalian dana disetujui resmi oleh Bendahara | `PENDING`, `EXPIRED`, `CANCELLED`, `IN_DOUBT` |
| `EXPIRED` / `CANCELLED` | *(Terminal)* | Status final, tidak dapat diubah lagi | Seluruh status lain |
| `REFUNDED` | *(Terminal)* | Status final, tidak dapat diubah lagi | Seluruh status lain |

| Status Asal (`payments`) | Status Tujuan yang Diizinkan | Kondisi / Pemicu | Status Terlarang (Ditolak Error 400) |
|---|---|---|---|
| `INITIATED` | `PENDING` | Instruksi transfer / QRIS berhasil ditampilkan ke pengguna | `SUCCESS`, `REFUNDED` |
| `PENDING` | `SUCCESS` | Webhook gateway terverifikasi / Rekonsiliasi auto-match valid | `INITIATED` |
| `PENDING` | `FAILED` | Gateway menolak pembayaran (status `deny` / `cancel`) | `INITIATED` |
| `PENDING` | `EXPIRED` | Melewati batas waktu tagihan 24 jam | `INITIATED` |
| `SUCCESS` | `REFUNDED` | Proses refund disahkan bendahara | `PENDING`, `INITIATED`, `EXPIRED` |
| `FAILED` / `EXPIRED` / `REFUNDED`| *(Terminal)* | Status final | Seluruh status lain |

### 2.1 Aturan Validasi Transisi & Kompatibilitas Status (Milestone 2.4 & 2.4.1)
Untuk menjamin integritas finansial dan konsistensi data, sistem menyediakan fungsi validasi terpusat pada `SpreadsheetService`:
1. **`isValidDonationStatusTransition(currentStatus, newStatus)`**:
   - Transisi sah dari `PENDING`: `PAID`, `PARTIAL`, `CANCELLED`, `EXPIRED`, `IN_DOUBT`.
   - Transisi sah dari `PARTIAL`: `PAID`, `REFUNDED`.
   - Transisi sah dari `PAID`: `REFUNDED`.
   - Transisi sah dari `IN_DOUBT`: `CANCELLED`, `PAID` (hasil investigasi dan rekonsiliasi pengurus).
   - Status Terminal (`CANCELLED`, `EXPIRED`, `REFUNDED`): terkunci permanen (tidak dapat bertransisi ke status mana pun).
   - Menolak status tidak dikenal meskipun status awal dan tujuan bernilai sama.
2. **`isValidPaymentStatusTransition(currentStatus, newStatus)`**:
   - Transisi sah dari `INITIATED`: `PENDING`, `FAILED`, `EXPIRED`.
   - Transisi sah dari `PENDING`: `SUCCESS`, `FAILED`, `EXPIRED`.
   - Transisi sah dari `SUCCESS`: `REFUNDED`.
   - Status Terminal (`FAILED`, `EXPIRED`, `REFUNDED`): terkunci permanen.
   - Menolak status tidak dikenal meskipun status awal dan tujuan bernilai sama.
3. **`validateFinancialAmounts(actualReceived, refunded, targetAmount)`**:
   - Memastikan seluruh nominal adalah angka riil berhingga dan non-negatif: $\text{actualReceived} \ge 0$, $\text{refunded} \ge 0$, $\text{targetAmount} \ge 0$.
   - Menolak input boolean, string kosong, null, undefined, NaN, dan non-finite Infinity.
   - Menegakkan invarian refund: $\text{refunded} \le \text{actualReceived}$.
   - Mengklasifikasikan transaksi: `ZERO_AMOUNT` (0, 0), `NO_REFUND` (refund = 0), `PARTIAL_REFUND` ($0 < \text{refunded} < \text{actualReceived}$), atau `FULL_REFUND` ($\text{refunded} = \text{actualReceived}$).
   - Menghitung status pembayaran kurang/lebih (`is_underpaid`, `is_overpaid`) terhadap target amount tanpa mengubah data (*pure function*).
4. **`isConsistentDonationPaymentStatus(donationStatus, paymentStatus)`**:
   - Memvalidasi konsistensi semantik pasangan status antara entitas `Donations` dan `Payments` berdasarkan enum resmi:
     - `Donations: PENDING` $\longleftrightarrow$ `Payments: INITIATED` atau `PENDING`
     - `Donations: PAID` $\longleftrightarrow$ `Payments: SUCCESS`
     - `Donations: PARTIAL` $\longleftrightarrow$ `Payments: SUCCESS` (dana tertangkap sebagian) atau `PENDING` (menunggu sisa pembayaran)
     - `Donations: CANCELLED` $\longleftrightarrow$ `Payments: FAILED`, `EXPIRED`, atau `INITIATED` (tidak pernah `SUCCESS` atau `REFUNDED`)
     - `Donations: EXPIRED` $\longleftrightarrow$ `Payments: EXPIRED` atau `FAILED`
     - `Donations: REFUNDED` $\longleftrightarrow$ `Payments: REFUNDED`
     - `Donations: IN_DOUBT` $\longleftrightarrow$ `Payments: FAILED`, `INITIATED`, atau `PENDING` (menunggu investigasi manual; tidak pernah `SUCCESS` atau `REFUNDED`)

### 2.2 Klarifikasi Definisi Status Finansial & Pembayaran
Sistem membedakan secara tegas tiga konsep finansial yang sering disalahartikan:
1. **Perbedaan Nominal Order (`target_amount`), Penerimaan Aktual (`actual_received_amount`), dan Pengembalian (`refunded_amount`)**:
   - `target_amount` adalah komitmen donasi awal yang diinputkan pengguna.
   - `actual_received_amount` adalah nominal riil yang diverifikasi masuk ke rekening bank / payment gateway.
   - `refunded_amount` adalah nominal pengembalian dana aktual kepada donatur.
2. **Makna Status Donation `PARTIAL` vs Partial Refund**:
   - Donation berstatus `PARTIAL` berarti terjadi pembayaran kurang saat penerimaan dana ($0 < \text{actual\_received\_amount} < \text{total\_amount}$).
   - Partial refund **BUKAN** status `PARTIAL`, melainkan donasi `PAID` yang memiliki nilai `refunded_amount > 0` dan $\text{refunded\_amount} < \text{actual\_received\_amount}$. Donasi `PAID` tidak berubah status menjadi `PARTIAL` akibat refund sebagian.
3. **Makna Status Payment `SUCCESS`**:
   - Status `SUCCESS` pada tabel `Payments` menandakan bahwa instrumen pembayaran telah berhasil diproses oleh bank/gateway.
   - Status `SUCCESS` **TIDAK menjamin** bahwa 100% nominal order diterima penuh (karena `paid_amount` dapat lebih kecil, menghasilkan Donasi berstatus `PARTIAL`).
   - Status `SUCCESS` **TIDAK menjamin** belum pernah terjadi refund (karena `refunded_amount` dapat bernilai $> 0$).

---

## 3. Sumber Perhitungan Resmi Total Dana per Program (*Single Source of Truth*)

Untuk mencegah inkonsistensi pelaporan dan risiko penghitungan ganda antara mutasi bank dan tagihan pembayaran, sistem menetapkan satu fungsi resmi: `getProgramCollectedTotal(programId, env)`.

### Formula Perhitungan Resmi (T-4 & Milestone 2.4.1):
$$\text{CollectedAmount}(P) = \sum_{d \in D_P} \max\big(0, \max(0, \text{actual\_received\_amount}(d)) - \max(0, \text{refunded\_amount}(d))\big)$$

Di mana:
1. **Single Source of Truth (SSOT)**: Perhitungan agregasi total dana program **HANYA dan EKSKLUSIF** bersumber dari tab `Donations`. Fungsi ini **TIDAK membaca tab `Payments` maupun tab `Transactions`**.
2. $D_P = \{ d \in \text{Donations} \mid d.\text{program\_id} = P \land d.\text{status} \in \{\text{'PAID'}, \text{'PARTIAL'}\} \}$ (Seluruh donasi sah yang telah berstatus terbayar penuh maupun sebagian).
3. $\text{actual\_received\_amount}(d)$ adalah nominal mutasi riil yang diterima kas. **Dilarang keras melakukan fallback ke nominal target (`target_amount`)** apabila nilai aktual kosong atau nol. Nilai non-numerik, string kosong, null, atau negatif disanitasi menjadi 0.
4. $\text{refunded\_amount}(d)$ adalah nominal pengembalian dana aktual yang dikurangkan dari donasi terkait. Nilai negatif disanitasi menjadi 0 sehingga tidak pernah menambah total dana terkumpul.
5. Status non-eligible ($d.\text{status} \in \{\text{'PENDING'}, \text{'EXPIRED'}, \text{'CANCELLED'}, \text{'REFUNDED'}, \text{'IN\_DOUBT'}\}$) bernilai kontribusi **Rp 0** terhadap total dana program.
6. **Catatan Setoran Langsung (*Direct Bank Deposits*)**: Setoran mutasi bank tanpa pesanan donasi terdaftar ($U_P$) **belum masuk ke dalam agregasi total dana program** sampai tersedianya mekanisme alokasi manual/otomatis resmi dari bendahara pada fase berikutnya.

> **Kaidah Pencegahan Double-Counting**:  
> Sistem **TIDAK menjalankan algoritma deduplikasi lintas-tab saat agregasi**. Pencegahan double-counting dicapai secara **arsitektural melalui prinsip isolasi Single Source of Truth (SSOT)**: seluruh dana masuk hanya diagregasi jika tercatat pada kolom `actual_received_amount` di tab `Donations`. Rekord penagihan pada `Payments` dan mutasi pada `Transactions` tidak pernah dijumlahkan secara independen ke agregasi program.

### 3.1 Definisi Eksplisit Timestamp Pengembalian Dana (*Refund Timestamps*)
Sistem membedakan timestamp refund pada dua level entitas:
1. **`Payments.refunded_at`**: Waktu riil saat dana pembayaran dikembalikan kepada pembayar/donatur oleh payment gateway atau kas bendahara.
2. **`Donations.refunded_at`**: Waktu saat komitmen donasi terkait dinyatakan secara resmi telah dibatalkan/dikembalikan dalam sistem pencatatan donasi beasiswa.
3. **Integritas Pengisian**: Timestamp refund **DILARANG diisi otomatis** jika hanya terjadi perubahan status administratif tanpa adanya pengembalian dana aktual.
4. **Retensi Kode Unik**: Penghitungan masa retensi 30 hari untuk status `REFUNDED` wajib menggunakan timestamp `refunded_at` yang valid. **Dilarang menganggap `created_at` atau `paid_at` sebagai waktu refund aktual** karena berisiko membebaskan kode unik terlalu cepat (*premature release*). Jika `refunded_at` kosong atau invalid, sistem menerapkan perilaku fail-safe dengan tetap mengunci kode unik.

### 3.2 Agregasi Batch Kinerja Tinggi & Paritas SSOT (`getAllProgramsCollectedTotals`)
Untuk menghindari pola pembacaan berulang ($N+1$ reads) saat menampilkan katalog publik, `SpreadsheetService.getAllProgramsCollectedTotals(env)` memindai tab `Donations` dalam **satu kali pembacaan tunggal (*single batch read*)**.
1. **Paritas Penuh terhadap SSOT**: Fungsi batch menggunakan fungsi kalkulasi bersih yang identik (`calculateNetCollectedAmount`), menjamin hasil penjumlahan batch tepat sama 100% dengan `getProgramCollectedTotal(programId, env)`.
2. **Eliminasi Fallback Redundan**: Program yang belum memiliki transaksi donasi secara langsung memperoleh nilai `0` dari kamus batch tanpa melakukan pembacaan ulang individual. Kompleksitas pembacaan terjamin $O(D)$ di mana $D$ adalah jumlah baris donasi, menggantikan kompleksitas lama $O(N \times D)$.

### 3.3 Kebijakan Fail-Closed Validasi Data Finansial (Milestone 2.4.2)
Untuk mencegah data korup atau anomali meningkatkan angka capaian dana secara semu, sistem menerapkan **kebijakan fail-closed ketat**:
1. **Perbedaan Nilai Finansial Nol vs Nilai Finansial Invalid**:
   - **Nilai Finansial Nol (0)**: Nilai sah berangka `0` (atau string numerik `'0'`). Menunjukkan donasi yang sah tanpa pengembalian dana ($\text{refund} = 0$). Transaksi berkontribusi penuh sebesar `actual_received_amount`.
   - **Nilai Finansial Invalid**: Nilai sel kosong (`''`, `null`, `undefined`), tipe boolean (`true`, `false`), `NaN`, non-finite `Infinity`, teks sembarang (misal `'CORRUPTED'`), angka negatif ($< 0$), atau refund yang melebihi penerimaan riil ($\text{refund} > \text{actual\_received}$).
2. **Aturan Evaluasi Fail-Closed**:
   - Jika `actual_received_amount` invalid $\longrightarrow$ Kontribusi transaksi adalah **Rp 0**.
   - Jika `refunded_amount` invalid $\longrightarrow$ Kontribusi transaksi adalah **Rp 0** (dilarang mengabaikan refund atau mengasumsikan refund = 0).
   - Jika `refunded_amount` negatif $\longrightarrow$ Kontribusi transaksi adalah **Rp 0** (tidak boleh menambah total donasi).
   - Jika $\text{refunded\_amount} > \text{actual\_received\_amount} \longrightarrow$ Kontribusi transaksi adalah **Rp 0**.
   - Transaksi HANYA berkontribusi positif jika kedua nilai valid dan $0 \le \text{refunded\_amount} \le \text{actual\_received\_amount}$, dengan nominal bersih: $\text{actual\_received\_amount} - \text{refunded\_amount}$.
3. **Konsekuensi Pelaporan & Transparansi**:
   - Total dana terkumpul (*collected amount*) dapat lebih rendah dari mutasi fisik jika terdapat anomali data, sampai data tersebut diperbaiki secara manual dan diverifikasi oleh bendahara di spreadsheet.
   - Sistem **TIDAK mengubah data spreadsheet secara otomatis**.
4. **Identifikasi Data Invalid untuk Kebutuhan Audit**:
   - Fungsi `SpreadsheetService.parseAndValidateFinancialPair(rawReceived, rawRefund)` mengembalikan objek audit terstruktur:
     `{ valid: false, error: '...', reason: '...', raw_received: ..., raw_refund: ... }`.
   - Alasan kegagalan terklasifikasi secara eksplisit: `NULL_OR_BOOLEAN`, `EMPTY_STRING`, `NAN`, `INFINITY`, `NEGATIVE`, dan `REFUND_EXCEEDS_RECEIVED`. Sistem tidak mengklaim auto-audit, melainkan menyediakan penandaan status invalid murni bagi proses rekonsiliasi manual.

---

## 4. Arsitektur Konsistensi Data Finansial (Saga & Audit Contract Patterns)

> [!WARNING]
> **Batasan Arsitektural Platform**: Google Sheets **BUKAN** basis data relasional ACID. Google Sheets tidak menyediakan transaksi multi-tabel atomik bawaan (`BEGIN ... COMMIT / ROLLBACK`) maupun *isolation level serializable*. Integritas data pada sistem ini dijamin sepenuhnya di level aplikasi melalui kombinasi:
> 1. Distributed mutex via `LockService.getScriptLock()` untuk mencegah *race condition* dan *concurrent writes* antar-eksekusi script.
> 2. Pola Transaksi Kompensasi (*Compensating Transaction Pattern*) untuk *atomic rollback* di level logika bisnis.
> 3. Kontrak Audit Finansial 5-Fase (*Financial Audit Contract*) dengan *audit trails* berstatus eksplisit.
> 4. Rekonsiliasi idempoten (*Idempotency Key & Safe In-Doubt Recovery*).

### 4.1 Evaluasi Konsistensi `createDonationOrder` (Compensating Transaction Pattern)

Pada Google Sheets, operasi pembuatan pesanan donasi melibatkan penulisan ke 3 tab berurutan: `Donors`, `Donations`, dan `Payments`.

Untuk mencegah status parsial yang menggantung jika salah satu operasi gagal:

```text
┌────────────────────────────────────────────────────────────────────────┐
│                   ALUR ATOMIK createDonationOrder                      │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼ LockService.getScriptLock(15000)
┌────────────────────────────────────────────────────────────────────────┐
│ 1. Validasi Input & Program Aktif                                      │
├────────────────────────────────────────────────────────────────────────┤
│ 2. Langkah A: Simpan / Perbarui Profil Donatur (Tab Donors)             │
│    └── Jika Gagal: Lepas Lock -> Lempar Error 500                      │
├────────────────────────────────────────────────────────────────────────┤
│ 3. Langkah B: Generate Kode Unik Bebas Tabrakan & Simpan Donasi        │
│    └── Jika Gagal: Kompensasi (Tandai log error) -> Lempar Error 500   │
├────────────────────────────────────────────────────────────────────────┤
│ 4. Langkah C: Simpan Tagihan Pembayaran (Tab Payments)                 │
│    └── Jika Gagal: Kompensasi -> Update Donations status = 'CANCELLED' │
│        Lepas Lock -> Lempar Error 500 (Klien TIDAK menerima sukses)    │
├────────────────────────────────────────────────────────────────────────┤
│ 5. Langkah D: Catat Audit Log (Tab AuditLogs)                          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    ▼ Lepas LockService
                       Return HTTP 201 Created (Sukses Penuh)
```

Jika terjadi kegagalan di Langkah C, sistem secara aktif membatalkan pesanan donasi di Langkah B (`status = CANCELLED`), mempertahankan kode unik dalam jendela retensi 48 jam demi keamanan mutasi terlambat, dan merespons klien dengan status gagal. Klien **tidak pernah** menerima respons sukses jika salah satu sub-langkah gagal.

### 4.2 Financial Audit Contract Pattern (Desain Arsitektural Persiapan Milestone 2.3)

> [!NOTE]
> **Status Kontrak Finansial**: Siklus hidup 5-tahap di bawah ini merupakan **kontrak arsitektural dan spesifikasi desain untuk Milestone 2.3 (Payment Reconciliation Engine)**, dan **BUKAN** fitur operasional yang aktif pada Milestone 2.1 / 2.1.4. Pada tahap saat ini, `logAudit()` bertindak sebagai pencatat log sinkron dengan bounded buffer darurat.

Pada Milestone 2.3, mesin rekonsiliasi pembayaran (*Payment Reconciliation Engine*) akan memproses mutasi bank berulang kali dan mengubah status entitas finansial (`payments.status = SUCCESS`, `donations.status = PAID`). Setiap mutasi status finansial wajib tunduk pada **Financial Audit Contract** dengan siklus hidup 5-tahap:

```text
  [1. INTENT]        ──► Catat niat mutasi (AuditLog status = 'INTENDED')
        │
        ▼
  [2. MUTATION]      ──► Eksekusi update multi-tab di dalam LockService
        │
        ├─► Berhasil ──► [3. OUTCOME]     ──► Catat sukses (AuditLog status = 'COMMITTED')
        │
        └─► Gagal    ──► [4. COMPENSATION]──► Rollback state (AuditLog status = 'COMPENSATED')
                                               Update status kembali ke state awal / CANCELLED
                                  │
                                  ▼
                         [5. IN-DOUBT RECOVERY]
                         Jika crash/timeout sebelum Outcome tercatat:
                         Batch scanner mendeteksi record 'INTENDED' > 5 menit,
                         memverifikasi state riil di spreadsheet,
                         dan melakukan auto-reconcile / alerting bendahara.
```

#### Rincian 5 Tahap Financial Audit Contract:
1. **Fase 1 — Intent (Pencatatan Niat Mutasi)**:
   - Sebelum mengubah baris data pada `Payments` atau `Donations`, catat record pada `AuditLogs` dengan aksi finansial (`UPDATE_PAYMENT_STATUS`, `VERIFY_TRANSACTION`, `REFUND_PAYMENT`) dan metadata status transaksi berupa `INTENDED`.
   - *Fail-Safe Pre-condition*: Sesuai aturan audit Milestone 2.1, jika pencatatan audit kritis ini gagal (misalnya lembar audit terkunci atau I/O error), mutasi finansial **DIBATALKAN SEKETIKA (`abort: true`)**. Tidak ada mutasi finansial yang boleh dieksekusi tanpa audit intent yang valid.
2. **Fase 2 — Lock & Mutation (Pengeksekusian Mutasi Terproteksi)**:
   - Dijalankan di dalam `LockService.getScriptLock(15000)` untuk mencegah *concurrent write* dari webhook paralel atau eksekusi rekonsiliasi simultan.
   - Melakukan pembaruan baris data:
     - `Payments`: status `PENDING` $\to$ `SUCCESS`, isi `paid_at`, tautkan `bank_transaction_id`.
     - `Donations`: status `PENDING` $\to$ `PAID`, isi `actual_received_amount`, isi `paid_at`.
     - `Transactions`: status verifikasi `UNVERIFIED` $\to$ `VERIFIED`, tautkan `matched_payment_id`.
3. **Fase 3 — Outcome (Pencatatan Hasil Komitmen)**:
   - Jika mutasi ketiga tab di Langkah 2 berhasil tanpa pengecualian (*exception*), catat log audit final dengan status `COMMITTED` yang memuat `before_state` dan `after_state` lengkap dalam format JSON.
4. **Fase 4 — Compensation (Tindakan Kompensasi Otomatis)**:
   - Jika salah satu penulisan pada Langkah 2 mengalami kegagalan/timeout:
     - Tangkap *exception*, jangan biarkan state menggantung.
     - Eksekusi aksi kompensasi: kembalikan record yang terlanjur terubah ke snapshot `before_state` aslinya.
     - Catat log audit dengan aksi kompensasi (`COMPENSATED`) dan sertakan alasan error secara detail.
     - Kembalikan respon gagal ke pemanggil dengan payload error yang informatif.
5. **Fase 5 — In-Doubt Recovery (Pemulihan Kondisi Ragu-Ragu)**:
   - Menangani skenario terburuk di mana runtime Google Apps Script terhenti mendadak (misalnya eksekusi melewati batas waktu kuota 6 menit / *script timeout*) setelah Langkah 1 atau sebagian Langkah 2 selesai, sebelum Langkah 3 tercatat.
   - Mekanisme pemulihan berkala (*Scheduled In-Doubt Scanner*):
     - Memindai entri `AuditLogs` yang memiliki status `INTENDED` tanpa pasangan `COMMITTED` atau `COMPENSATED` yang berusia $> 5$ menit.
     - Melakukan verifikasi silang (*cross-verification*) terhadap data riil pada tab `Payments`, `Donations`, dan `Transactions`.
     - Jika mutasi terbukti sudah masuk secara utuh, sistem secara otomatis menerbitkan log penutup `RECONCILED_COMMITTED`.
     - Jika mutasi terbukti separuh jalan atau tidak masuk, sistem mengeksekusi kompensasi pembersihan dan membunyikan alert darurat ke pengelola.

---

## 5. Generator Kode Unik & Aturan Kedaluwarsa

### 5.1 Analisis Tabrakan & Birthday Paradox
Kode unik nominal integer $c \in [1, 999]$ menyediakan tepat **999 permutasi unik** (tanpa kode `000`).
* Pada $N = 999$, jika terdapat $k = 38$ transaksi dengan nominal pokok sama dalam waktu bersamaan, probabilitas tabrakan mencapai $\ge 50\%$.
* Tabrakan lintas-nominal (*Cross-Nominal Collision*) dapat terjadi jika $A_1 + c_1 = A_2 + c_2$.

### 5.2 Aturan Penguncian & Batas Penggunaan Ulang Kode:
1. **Jendela Tagihan Aktif**: 24 jam (`payments.expires_at = created_at + 24h`).
2. **Masa Tenggang Mutasi Terlambat (*Grace Period*)**: 24 jam tambahan (`grace_period_expires_at = created_at + 48h`) untuk mengantisipasi kliring bank antar-jaringan atau keterlambatan email.
3. **Aturan Penguncian & Retensi Aman (*Reuse Lockout*)**:
   - **`PENDING`, `EXPIRED`, `CANCELLED`**: Kode terkunci minimal **48 jam** sejak `created_at`. Pesanan yang dibatalkan (`CANCELLED`) tidak boleh langsung dibebaskan demi mencegah tabrakan dengan transfer donatur yang terlanjur terkirim sebelum membatalkan pesanan.
   - **`PAID` dan `PARTIAL`**: Kode dipertahankan dalam riwayat selama minimal **30 hari** sejak waktu penyelesaian pembayaran (`paid_at` / `updated_at`).
   - **`REFUNDED`**: Kode dipertahankan dalam riwayat selama minimal **30 hari**.
   - **Fail-Safe Timestamp**: Jika timestamp transaksi tidak valid atau kosong, kode dilarang dibebaskan.
4. **Kriteria Penerimaan Pencegahan Tabrakan Lintas-Nominal (*Cross-Nominal Collision*, Milestone 2.3)**:
   - Generator kode unik wajib memastikan tidak ada dua pesanan aktif/retained dengan `total_amount` ($A_{\text{new}} + c_{\text{candidate}} = A_{\text{existing}} + c_{\text{existing}}$) yang identik dalam jendela retensi yang relevan.
   - Sistem dilarang hanya memeriksa keunikan pasangan $(A, c)$, dan tidak boleh mengklaim kode unik tiga digit menjamin keunikan total transfer tanpa pemeriksaan total nominal tersebut.

---

## 6. Spesifikasi Kolom Tab `AuditLogs`

Tab `AuditLogs` pada Google Sheets mencatat setiap intervensi dan perubahan status data penting dengan format kolom terstandarisasi:

| No | Nama Kolom | Tipe Data | Keterangan |
|---|---|---|---|
| A | `log_id` | String | Identifier unik log (`LOG-YYYYMMDD-XXXX`) |
| B | `actor_user_id` | String | ID pengguna pelaku aksi atau `'SYSTEM'` |
| C | `timestamp` | ISO 8601 | Waktu pasti kejadian (`YYYY-MM-DDTHH:mm:ss+07:00`) |
| D | `action` | Enum | `CREATE_DONATION`, `UPDATE_PAYMENT_STATUS`, `VERIFY_TRANSACTION`, `CANCEL_DONATION`, `CREATE_PROGRAM` |
| E | `entity_type` | String | `donations`, `payments`, `scholarship_programs`, `donors`, `bank_transactions` |
| F | `entity_id` | String | ID spesifik record yang mengalami perubahan |
| G | `reason` | String | Alasan perubahan status atau catatan bendahara |
| H | `before_state` | JSON String | Snapshot data sebelum modifikasi |
| I | `after_state` | JSON String | Snapshot data setelah modifikasi |

---

## 7. Proteksi Data Pribadi pada Endpoint Publik

Sistem menegakkan batas privasi ketat (*Privacy Boundary*) antara endpoint publik dan manajemen:
1. **Endpoint `GET ?action=programs` & `program_detail`**:
   - Hanya menyajikan ringkasan program, deskripsi, target dana, dan capaian dana terkumpul.
   - Daftar donatur terbaru (`recent_donors`) **HANYA** menyajikan: `name` (atau `"Anonim"` jika anonim), `amount`, `is_alumni`, `time_ago`, dan `message`.
   - **DILARANG KERAS** menyertakan: email, nomor HP, NIM, nomor rekening, atau data PII lainnya.
2. **Endpoint `POST ?action=create_donation`**:
   - Hanya menerima data input pendaftaran donasi baru.
   - Tidak memiliki hak untuk memodifikasi status transaksi yang sudah ada atau membaca data donatur lain.

---

## 8. Implementasi & Kontrak Arsitektur Milestone 2.3 (Donation Order Service)

### 8.1 Alur Pembuatan Pesanan (`createDonationOrder`)
1. **Validasi Input**:
   - Program beasiswa terdaftar dan aktif (`is_active == true`).
   - Nominal donasi valid: bilangan bulat positif $\ge \text{Rp } 10.000$ dan $\le \text{Rp } 100.000.000.000$.
   - Validasi data donatur (format email, format nomor HP, batas panjang nama 100 karakter).
   - Sanitasi doa donatur melalui `SpreadsheetService.sanitizeAndValidateMessageDoa()`.
   - Validasi format dan panjang `idempotency_key` (8–128 karakter alfanumerik + karakter pemisah standar).
2. **Idempotency Enforcement & Lifecycle Replay (Milestones 2.3.1 & 2.4)**:
   - Pencarian record berdasarkan `idempotency_key` pada tab `Donations` (indeks kolom 3).
   - Validasi payload lengkap terhadap 8 parameter permintaan logis: `program_id`, `amount`, `donor_name`, `donor_email`, `donor_phone`, `is_anonymous`, `message_doa`, dan `is_message_public`.
   - Normalisasi simetris nilai input: penanganan `null`, `undefined`, dan string kosong secara deterministik (default ke `'anonim'` dan format telepon angka bersih).
   - Jika payload berbeda: tolak dengan error `IDEMPOTENCY_CONFLICT` (HTTP 409) tanpa membocorkan PII donatur asli.
   - Evaluasi siklus hidup (*lifecycle state evaluation*):
     - `CANCELLED`: tolak dengan 409 `IDEMPOTENCY_ORDER_CANCELLED`.
     - `IN_DOUBT`: tolak dengan 409 `IDEMPOTENCY_ORDER_IN_DOUBT`.
     - `EXPIRED`: tolak dengan 409 `IDEMPOTENCY_ORDER_EXPIRED`.
     - `REFUNDED`: tolak dengan 409 `IDEMPOTENCY_ORDER_REFUNDED`.
     - `PAID` / `PARTIAL`: kembalikan pesanan asli (*idempotent replay*, HTTP 200) dengan pesan bahwa pembayaran telah diselesaikan tanpa membuat kewajiban tagihan baru.
     - `PENDING`: kembalikan instruksi pembayaran pesanan asli (*idempotent replay*, HTTP 200).
3. **Penguncian Konkurensi**:
   - Seluruh mutasi dilindungi oleh `LockService.getScriptLock(15000)`.
   - Double-check idempotency dan status program di dalam blok lock.
4. **Generator Kode Unik Anti-Tabrakan Lintas-Nominal**:
   - Kode unik integer 3-digit ($c \in [1, 999]$).
   - Verifikasi jendela retensi nominal sejenis via `SpreadsheetService.isUniqueCodeInRetentionWindow(baseAmount, candidate, 30)`.
   - Verifikasi tabrakan nominal total transfer lintas-nominal: memastikan $A_{\text{new}} + c_{\text{candidate}} \neq A_{\text{existing}} + c_{\text{existing}}$ untuk seluruh pesanan aktif/retained.
5. **Urutan Penulisan & Kompensasi (*Compensating Action*)**:
   - Langkah A: Tulis profil donatur ke tab `Donors`.
   - Langkah B: Tulis record donasi ke tab `Donations` dengan status awal `PENDING`.
   - Langkah C: Tulis instruksi pembayaran ke tab `Payments` dengan status awal `INITIATED`.
   - **Penanganan Kegagalan**:
     - Jika penulisan Donations (Langkah B) gagal setelah profil Donors tertulis, sistem mengeksekusi kompensasi orphan donor (SEC-03): menandai record donatur baru dengan claim_status = 'ORPHAN_CANCELLED'. Profil donatur yang sudah ada sebelumnya tidak disentuh atau dihapus.
     - Jika penulisan Payments (Langkah C) gagal, sistem mengeksekusi kompensasi: membatalkan donasi terkait (status = CANCELLED) dan mencatat audit log COMPENSATED. Klien menerima respon gagal, tidak ada sukses semu.
     - Jika kompensasi pembatalan juga gagal (kegagalan ganda), transaksi ditandai status = IN_DOUBT, audit darurat dicatat, dan sistem merespons error TRANSACTION_IN_DOUBT.
     - **Sanitasi Error Teknis (SEC-07)**: Seluruh respons kegagalan API disanitasi dan dilokalisasi, tidak pernah mengekspos exception teknis internal Google Sheets, path file, atau stack trace kepada klien publik.
   - Langkah D: Catat log audit keberhasilan (`action = CREATE_DONATION`, `actor = GUEST_DONOR`, `status = COMMITTED`).

### 8.2 Batasan Ruang Lingkup & Keterbukaan (*Explicit Disclosures*)
1. **Tidak Ada Integrasi Payment Gateway Riil**: Milestone 2.3 & 2.4 hanya memvalidasi alur backend dan inisialisasi instruksi penagihan. Tidak ada koneksi API payment gateway riil (Midtrans/Xendit) pada milestone ini.
2. **Lingkungan Pengujian Mock Node.js VM**: Pengujian unit pada test suite dijalankan di atas in-memory mock VM Node.js. Mock ini memvalidasi integritas logika algoritma, namun bukan bukti reliabilitas jaringan atau kuota kuantitatif Google Sheets produksi. Sistem belum pernah diuji pada runtime Google Apps Script nyata maupun Google Sheets live.
3. **Sifat Akun Donatur Tamu**: Pembuatan pesanan donatur tamu (*guest order*) tidak memvalidasi kepemilikan email/identitas secara kriptografis (klaim resmi akun dilakukan pada Phase 3).
4. **Status Pembuatan Pesanan Bukan Bukti Bayar**: Terbitnya pesanan donasi (`status = PENDING`, pembayaran `INITIATED`) sama sekali tidak mengimplikasikan dana telah diterima atau diverifikasi kas organisasi. Dana baru dihitung masuk setelah rekonsiliasi mutasi selesai (`PAID` atau `PARTIAL`).
5. **Kontrak Status API di Level JSON (Bukan HTTP Transport)**: Google Apps Script `ContentService` secara teknis selalu merespons dengan HTTP 200 OK pada layer transport jaringan. Kode status HTTP aplikasi (`200`, `201`, `400`, `404`, `409`, `429`, `500`) termuat di dalam body JSON atribut `statusCode`. Klien frontend dan proxy Netlify Functions membaca dan memetakan kode status dari atribut JSON tersebut.
6. **Belum Ada Autentikasi / RBAC Produksi**: Pengelolaan peran pengguna dan izin akses masih ditunda hingga Phase 3 saat integrasi Google Sign-In dan skema Users/UserRoles diaktifkan.
