/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * ProgramService.gs - Program & Public Catalog Read-Only Service (Milestone 2.2)
 * 
 * Public API service to fetch scholarship programs, program details, verified
 * collected fund progress, and privacy-filtered recent donors list.
 * ============================================================================
 */

var ProgramService = (function() {

  /**
   * Helper to format relative time in Indonesian
   */
  function formatTimeAgo(dateInput, nowMs) {
    if (!dateInput) return '';
    var dateMs = (dateInput instanceof Date) ? dateInput.getTime() : new Date(dateInput).getTime();
    if (isNaN(dateMs)) return '';

    var currentMs = (typeof nowMs === 'number' && !isNaN(nowMs)) ? nowMs : Date.now();
    var diffMs = Math.max(0, currentMs - dateMs);
    var diffSec = Math.floor(diffMs / 1000);
    var diffMin = Math.floor(diffSec / 60);
    var diffHour = Math.floor(diffMin / 60);
    var diffDay = Math.floor(diffHour / 24);
    var diffMonth = Math.floor(diffDay / 30);

    if (diffSec < 60) return 'Baru saja';
    if (diffMin < 60) return diffMin + ' menit yang lalu';
    if (diffHour < 24) return diffHour + ' jam yang lalu';
    if (diffDay < 30) return diffDay + ' hari yang lalu';
    return diffMonth + ' bulan yang lalu';
  }

  /**
   * Serializes recent donors list with strict privacy boundaries (Milestone 2.2 Section 3).
   * - Anonymized donors displayed as "Anonim".
   * - PII (email, phone, student_id_number, user_id, bank details) is NEVER included.
   * - message_doa is ONLY included if public and approved by moderation.
   * - Sorted descending by latest transaction timestamp.
   * - Pure function: does not mutate inputs.
   */
  function serializeRecentDonors(donations, donorMap, options) {
    if (!Array.isArray(donations)) return [];
    options = options || {};
    var limit = (typeof options.limit === 'number' && options.limit > 0) 
      ? Math.min(Math.max(1, options.limit), 50) 
      : 10;
    var nowMs = options.nowMs;
    donorMap = donorMap || {};

    var sanitized = [];

    for (var i = 0; i < donations.length; i++) {
      var d = donations[i];
      if (!d) continue;

      // Status check: only verified PAID or PARTIAL donations
      var status = String(d.status || '').trim().toUpperCase();
      if (status !== CONFIG.DONATION_STATUS.PAID && status !== CONFIG.DONATION_STATUS.PARTIAL) {
        continue;
      }

      var actualAmount = Number(d.actual_received_amount) || 0;
      var refundAmount = Number(d.refunded_amount) || 0;
      var netAmount = Math.max(0, actualAmount - refundAmount);

      // Do not list donations with 0 net contribution (e.g. fully refunded)
      if (netAmount <= 0) {
        continue;
      }

      var donorId = String(d.donor_id || '').trim();
      var donor = donorMap[donorId] || {};

      // Privacy Rule: Anonymity (Donations.is_anonymous OR Donors.is_anonymous)
      var isAnon = (d.is_anonymous === true || d.is_anonymous === 'TRUE' ||
                    donor.is_anonymous === true || donor.is_anonymous === 'TRUE');

      var displayName = 'Anonim';
      if (!isAnon) {
        var rawName = String(donor.full_name || d.donor_name || '').trim();
        // Fallback: Jika nama kosong, null, atau tidak valid, tetap gunakan label netral "Anonim"
        if (rawName.length > 0 && rawName.toLowerCase() !== 'null' && rawName.toLowerCase() !== 'undefined') {
          displayName = rawName;
        }
      }

      // Privacy Rule: Alumni flag
      var isAlumni = (donor.is_alumni === true || donor.is_alumni === 'TRUE');

      // Privacy Rule: Message Doa Moderation & Consent
      var isPublicDoa = (d.is_message_public === true || d.is_message_public === 'TRUE');
      var modStatus = String(d.message_moderation_status || '').trim().toUpperCase();
      var isApprovedDoa = (modStatus === CONFIG.MESSAGE_MODERATION_STATUS.APPROVED);

      var safeMessageDoa = '';
      if (isPublicDoa && isApprovedDoa && typeof d.message_doa === 'string') {
        var cleanMsg = d.message_doa.trim();
        safeMessageDoa = cleanMsg.substring(0, 200);
      }

      var timeDate = d.paid_at || d.created_at;
      var timeAgo = formatTimeAgo(timeDate, nowMs);

      var timestampSort = (timeDate instanceof Date) ? timeDate.getTime() : new Date(timeDate).getTime();
      if (isNaN(timestampSort)) timestampSort = 0;

      sanitized.push({
        display_name: displayName,
        amount: netAmount,
        is_alumni: Boolean(isAlumni),
        time_ago: timeAgo,
        message_doa: safeMessageDoa,
        _sortTime: timestampSort
      });
    }

    // Sort by latest timestamp descending
    sanitized.sort(function(a, b) {
      return b._sortTime - a._sortTime;
    });

    // Remove internal sorting helper field and apply limit
    var finalResult = [];
    for (var j = 0; j < Math.min(sanitized.length, limit); j++) {
      var item = sanitized[j];
      finalResult.push({
        display_name: item.display_name,
        amount: item.amount,
        is_alumni: item.is_alumni,
        time_ago: item.time_ago,
        message_doa: item.message_doa
      });
    }

    return finalResult;
  }

  /**
   * Fetches recent donors for a given program ID from spreadsheet
   */
  function getRecentDonorsForProgram(programId, options, env) {
    if (!programId) return [];
    options = options || {};

    try {
      var ss = getTargetSpreadsheet(env);
      if (!ss) return [];
      var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
      var donorSheet = ss.getSheetByName(CONFIG.SHEETS.DONORS);

      if (!donationSheet || donationSheet.getLastRow() <= 1) {
        return [];
      }

      var donCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONATIONS);
      var donRows = donationSheet.getRange(2, 1, donationSheet.getLastRow() - 1, donCols.length).getValues();

      // Map donor records if Donors sheet exists
      var donorMap = {};
      if (donorSheet && donorSheet.getLastRow() > 1) {
        var donorCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONORS);
        var donorRows = donorSheet.getRange(2, 1, donorSheet.getLastRow() - 1, donorCols.length).getValues();
        var dIdIdx = donorCols.indexOf('id');
        var dNameIdx = donorCols.indexOf('full_name');
        var dAlumniIdx = donorCols.indexOf('is_alumni');
        var dAnonIdx = donorCols.indexOf('is_anonymous');

        for (var d = 0; d < donorRows.length; d++) {
          var dRow = donorRows[d];
          var dId = String(dRow[dIdIdx]).trim();
          if (dId) {
            donorMap[dId] = {
              full_name: dNameIdx !== -1 ? dRow[dNameIdx] : '',
              is_alumni: dAlumniIdx !== -1 ? dRow[dAlumniIdx] : false,
              is_anonymous: dAnonIdx !== -1 ? dRow[dAnonIdx] : false
            };
          }
        }
      }

      var progIdx = donCols.indexOf('program_id');
      var matchingDonations = [];

      for (var i = 0; i < donRows.length; i++) {
        var row = donRows[i];
        var rProg = String(row[progIdx]).trim();
        if (rProg === String(programId).trim()) {
          var donObj = {};
          for (var c = 0; c < donCols.length; c++) {
            donObj[donCols[c]] = row[c];
          }
          matchingDonations.push(donObj);
        }
      }

      return serializeRecentDonors(matchingDonations, donorMap, options);
    } catch (err) {
      Logger.log('Error in getRecentDonorsForProgram: ' + err.message);
      return [];
    }
  }

  /**
   * Reads raw programs list from spreadsheet with column mapping
   */
  function fetchRawPrograms(env) {
    try {
      var ss = getTargetSpreadsheet(env);
      if (!ss) return [];
      var progSheet = ss.getSheetByName(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
      if (!progSheet || progSheet.getLastRow() <= 1) {
        return [];
      }

      var cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
      var rows = progSheet.getRange(2, 1, progSheet.getLastRow() - 1, cols.length).getValues();
      var programs = [];

      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row[0]) continue;

        var prog = {};
        for (var c = 0; c < cols.length; c++) {
          prog[cols[c]] = row[c];
        }
        programs.push(prog);
      }

      return programs;
    } catch (err) {
      Logger.log('Error fetching raw programs: ' + err.message);
      return [];
    }
  }

  /**
   * Public Catalog: Get all active scholarship programs
   * - Only active programs are included.
   * - Computes collected_amount and progress_percentage safely.
   * - Performance Optimization (Milestone 2.4): Uses batch getAllProgramsCollectedTotals to eliminate N+1 reads.
   */
  function getPrograms(env) {
    var rawPrograms = fetchRawPrograms(env);
    var totalsMap = (typeof SpreadsheetService.getAllProgramsCollectedTotals === 'function')
      ? SpreadsheetService.getAllProgramsCollectedTotals(env)
      : {};
    var result = [];

    for (var i = 0; i < rawPrograms.length; i++) {
      var p = rawPrograms[i];
      var isActive = (p.is_active === true || p.is_active === 'TRUE');
      if (!isActive) {
        // Inactive programs MUST NOT appear in public catalog
        continue;
      }

      var progId = String(p.id).trim();
      var targetAmount = Number(p.target_amount) || 0;
      var collectedAmount = (totalsMap && typeof totalsMap === 'object')
        ? (totalsMap[progId] || 0)
        : SpreadsheetService.getProgramCollectedTotal(progId, env);
      var progressPercentage = (targetAmount > 0)
        ? Math.round((collectedAmount / targetAmount) * 10000) / 100
        : 0;

      result.push({
        id: progId,
        code: String(p.code || ''),
        title: String(p.title || ''),
        slug: String(p.slug || ''),
        description: String(p.description || ''),
        category: String(p.category || ''),
        target_amount: targetAmount,
        collected_amount: collectedAmount,
        progress_percentage: progressPercentage,
        start_date: p.start_date instanceof Date ? p.start_date.toISOString() : String(p.start_date || ''),
        end_date: p.end_date instanceof Date ? p.end_date.toISOString() : String(p.end_date || ''),
        is_active: true
      });
    }

    return result;
  }

  /**
   * Helper: Formats a program detail object with sanitized recent donors (Milestone 2.4)
   */
  function buildProgramDetail(p, env) {
    if (!p) return null;
    var isActive = (p.is_active === true || p.is_active === 'TRUE');
    if (!isActive) {
      // Inactive program is treated as not available in public catalog
      return null;
    }

    var progId = String(p.id).trim();
    var targetAmount = Number(p.target_amount) || 0;
    var collectedAmount = SpreadsheetService.getProgramCollectedTotal(progId, env);
    var progressPercentage = (targetAmount > 0)
      ? Math.round((collectedAmount / targetAmount) * 10000) / 100
      : 0;

    var recentDonors = getRecentDonorsForProgram(progId, { limit: 10 }, env);

    return {
      id: progId,
      code: String(p.code || ''),
      title: String(p.title || ''),
      slug: String(p.slug || ''),
      description: String(p.description || ''),
      category: String(p.category || ''),
      target_amount: targetAmount,
      collected_amount: collectedAmount,
      progress_percentage: progressPercentage,
      start_date: p.start_date instanceof Date ? p.start_date.toISOString() : String(p.start_date || ''),
      end_date: p.end_date instanceof Date ? p.end_date.toISOString() : String(p.end_date || ''),
      is_active: true,
      recent_donors: recentDonors
    };
  }

  /**
   * Public Catalog: Get program details by ID (with sanitized recent donors)
   */
  function getProgramById(programId, env) {
    if (!programId) return null;
    var rawPrograms = fetchRawPrograms(env);
    var targetId = String(programId).trim().toUpperCase();

    for (var i = 0; i < rawPrograms.length; i++) {
      var p = rawPrograms[i];
      if (String(p.id).trim().toUpperCase() === targetId) {
        return buildProgramDetail(p, env);
      }
    }

    return null;
  }

  /**
   * Public Catalog: Get program details by slug (with sanitized recent donors)
   * Optimization (Milestone 2.4): Directly builds detail without redundant fetchRawPrograms call.
   */
  function getProgramBySlug(slug, env) {
    if (!slug) return null;
    var rawPrograms = fetchRawPrograms(env);
    var targetSlug = String(slug).trim().toLowerCase();

    for (var i = 0; i < rawPrograms.length; i++) {
      var p = rawPrograms[i];
      if (String(p.slug || '').trim().toLowerCase() === targetSlug) {
        return buildProgramDetail(p, env);
      }
    }

    return null;
  }

  /**
   * Public helper alias for verified collected total
   */
  function getProgramVerifiedTotal(programId, env) {
    return SpreadsheetService.getProgramCollectedTotal(programId, env);
  }

  return {
    getPrograms: getPrograms,
    getProgramById: getProgramById,
    getProgramBySlug: getProgramBySlug,
    getProgramVerifiedTotal: getProgramVerifiedTotal,
    getRecentDonorsForProgram: getRecentDonorsForProgram,
    serializeRecentDonors: serializeRecentDonors,
    formatTimeAgo: formatTimeAgo
  };
})();
