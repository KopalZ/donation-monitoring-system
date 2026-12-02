/**
 * Mock data initial dataset for immediate dashboard demonstration
 * Matches the schema of Google Sheets tab "Transactions" & "Bank Configuration"
 * Environment: TEST (Sandbox Mode)
 */

const BANK_READINESS_CONFIG = [
  { bank_name: "BRI", parser_version: "1.2.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Menunggu Pengujian Email Asli (Rekening Siap)" },
  { bank_name: "Bank Jago", parser_version: "1.0.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Menunggu Pengujian Email Asli (Rekening Siap)" },
  { bank_name: "BCA", parser_version: "1.0.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Parser Sintetis (Belum Ada Rekening)" },
  { bank_name: "Mandiri", parser_version: "1.0.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Parser Sintetis (Belum Ada Rekening)" },
  { bank_name: "BNI", parser_version: "1.0.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Parser Sintetis (Belum Ada Rekening)" },
  { bank_name: "BSI", parser_version: "1.0.0", parser_readiness: "EXPERIMENTAL", real_fixture_count: 0, status_desc: "Parser Sintetis (Belum Ada Rekening)" }
];

const INITIAL_TRANSACTIONS = [
  {
    transaction_id: "JAGO-20261110-001",
    bank: "Bank Jago",
    transaction_date: "2026-11-10T14:15:00+07:00",
    received_at: "2026-11-10T14:15:30+07:00",
    transaction_type: "CREDIT",
    amount: 500000,
    description: "DONASI BANTUAN PENDIDIKAN KOMUNITAS (SYNTHETIC)",
    account_alias: "JAGO-1021***881",
    source: "GMAIL_AUTO",
    verification_status: "UNVERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_jago_20261110_001"
  },
  {
    transaction_id: "BRI-20261110-002",
    bank: "BRI",
    transaction_date: "2026-11-10T17:30:15+07:00",
    received_at: "2026-11-10T17:31:00+07:00",
    transaction_type: "CREDIT",
    amount: 300000,
    description: "DONASI BULANAN BANTUAN PENDIDIKAN DARI HENDRA (SYNTHETIC)",
    account_alias: "BRI-0012***502",
    source: "GMAIL_AUTO",
    verification_status: "UNVERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_bri_20261110_002"
  },
  {
    transaction_id: "BCA-20261110-003",
    bank: "BCA",
    transaction_date: "2026-11-10T14:25:10+07:00",
    received_at: "2026-11-10T14:25:40+07:00",
    transaction_type: "CREDIT",
    amount: 500000,
    description: "DONASI DANA PENDIDIKAN ANGKATAN 2018 (SYNTHETIC)",
    account_alias: "BCA-1480***881",
    source: "GMAIL_AUTO",
    verification_status: "VERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_bca_20261110_003"
  },
  {
    transaction_id: "MDR-20261110-004",
    bank: "Mandiri",
    transaction_date: "2026-11-10T15:10:22+07:00",
    received_at: "2026-11-10T15:11:05+07:00",
    transaction_type: "CREDIT",
    amount: 1250000,
    description: "INFAQ BEASISWA DARI AHMAD FAUZI (SYNTHETIC)",
    account_alias: "MDR-1310***745",
    source: "GMAIL_AUTO",
    verification_status: "VERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_mdr_20261110_004"
  },
  {
    transaction_id: "BNI-20261110-005",
    bank: "BNI",
    transaction_date: "2026-11-10T16:45:00+07:00",
    received_at: "2026-11-10T16:45:30+07:00",
    transaction_type: "CREDIT",
    amount: 750000,
    description: "BANTUAN BIAYA PENDIDIKAN PELAJAR (SYNTHETIC)",
    account_alias: "BNI-0238***201",
    source: "GMAIL_AUTO",
    verification_status: "UNVERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_bni_20261110_005"
  },
  {
    transaction_id: "BSI-20261110-006",
    bank: "BSI",
    transaction_date: "2026-11-10T18:05:00+07:00",
    received_at: "2026-11-10T18:05:45+07:00",
    transaction_type: "CREDIT",
    amount: 2000000,
    description: "WAKAF TUNAI DAN BEASISWA ALUMNI UPI (SYNTHETIC)",
    account_alias: "BSI-7192***465",
    source: "GMAIL_AUTO",
    verification_status: "UNVERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_bsi_20261110_006"
  },
  {
    transaction_id: "WH-JAGO-20261110-007",
    bank: "Bank Jago",
    transaction_date: "2026-11-10T19:00:00+07:00",
    received_at: "2026-11-10T19:00:12+07:00",
    transaction_type: "CREDIT",
    amount: 1000000,
    description: "DONASI VIA WEBHOOK SIMULASI BANK JAGO",
    account_alias: "JAGO-1021***881",
    source: "WEBHOOK_SIMULATION",
    verification_status: "UNVERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "webhook_jago_manual_007"
  },
  {
    transaction_id: "JAGO-OUT-20261110-008",
    bank: "Bank Jago",
    transaction_date: "2026-11-10T10:30:00+07:00",
    received_at: "2026-11-10T10:30:45+07:00",
    transaction_type: "DEBIT",
    amount: 1500000,
    description: "PENYALURAN BEASISWA SEMESTER 5 MAHASISWA B (SYNTHETIC)",
    account_alias: "JAGO-1021***881",
    source: "GMAIL_AUTO",
    verification_status: "VERIFIED",
    processing_status: "PROCESSED",
    source_message_id: "msg_gmail_jago_out_008"
  }
];

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { INITIAL_TRANSACTIONS, BANK_READINESS_CONFIG };
}
