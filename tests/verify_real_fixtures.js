/**
 * ============================================================================
 * verify_real_fixtures.js - Audit Real Email Fixtures & Parser Readiness
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const realDir = path.join(__dirname, 'sample_bank_emails', 'real');

// Setup VM sandbox with Apps Script modules
const sandbox = {
  console: console,
  Logger: { log: () => {} },
  Date: Date,
  Math: Math,
  String: String,
  Number: Number,
  parseFloat: parseFloat,
  parseInt: parseInt,
  isNaN: isNaN,
  JSON: JSON,
  PropertiesService: {
    getScriptProperties: () => ({ getProperty: () => null })
  },
  SpreadsheetApp: {}
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');
loadGs('BankParsers.gs');

const BankParsers = sandbox.BankParsers;
const CONFIG = sandbox.CONFIG;

console.log('\n======================================================');
console.log('🔍 AUDIT STATUS KESIAPAN PARSER BANK (REAL FIXTURES)');
console.log('======================================================');

const targetBanks = [
  { bank: 'BRI', realFile: 'bri_credit_real.txt' },
  { bank: 'Bank Jago', realFile: 'jago_credit_real.txt' },
  { bank: 'BCA', realFile: 'bca_credit_real.txt' },
  { bank: 'Mandiri', realFile: 'mandiri_credit_real.txt' },
  { bank: 'BNI', realFile: 'bni_credit_real.txt' },
  { bank: 'BSI', realFile: 'bsi_credit_real.txt' }
];

let realFoundCount = 0;

targetBanks.forEach(item => {
  const filePath = path.join(realDir, item.realFile);
  const exists = fs.existsSync(filePath);

  if (exists) {
    const rawContent = fs.readFileSync(filePath, 'utf8');
    if (!rawContent.includes('[TEMPLATE EMAIL ASLI')) {
      const parsed = BankParsers.parseBankEmail('', '', rawContent);
      if (parsed.classification === 'TRANSACTION_SUCCESS' && parsed.amount > 0) {
        console.log(`  \x1b[32m✔ [VERIFIED AVAILABLE]:\x1b[0m ${item.bank} - Fixture asli terverifikasi (Nominal: Rp ${parsed.amount})`);
        realFoundCount++;
        return;
      }
    }
  }

  console.log(`  \x1b[33m⏳ [EXPERIMENTAL]:\x1b[0m ${item.bank} - Belum ada email asli yang diverifikasi (Menunggu input user)`);
});

console.log('------------------------------------------------------');
if (realFoundCount === 0) {
  console.log('  ⚠️ Status: 0 Fixture Asli Ditemukan.');
  console.log('  🛡️ Perlindungan Integritas: Status BRI & Bank Jago tetap EXPERIMENTAL.');
  console.log('  💡 Panduan: Silakan tempelkan email asli yang sudah disamarkan');
  console.log('     pada folder tests/sample_bank_emails/real/ sesuai README_SANITASI.md.');
} else {
  console.log(`  ✅ ${realFoundCount} Bank terbukti memiliki fixture asli terverifikasi.`);
}
console.log('======================================================\n');

