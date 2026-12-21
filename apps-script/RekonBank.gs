/** RekonBank.gs — Rekon bank per rekening: saldo akun bank di TB vs saldo akhir RK (Treasury).
 *
 *  Semua hitungan di server. Yang dikirim ke halaman web hanya selisih dan status per rekening,
 *  tidak pernah saldo TB atau saldo RK.
 *
 *  Sumber data:
 *  - TB: payload TB per unit yang sudah di-upload tim di web (tab Files, Kind 'tb').
 *  - RK: Sheet "Cashflow Treasury PBR", tab Saldo_Rekening_Bulanan
 *        (Bulan | Unit | Bank | Rekening | Saldo_Akhir | Selisih_RK | Tanggal_Terakhir | Final | Sumber | Diperbarui).
 *        Satu baris per rekening per bulan. Final = TRUE kalau saldo itu sudah saldo akhir bulan.
 *
 *  Pasangan akun TB dan rekening RK dicari otomatis: bank yang sama (BCA, BNI, BRI, Mandiri, ...)
 *  dan nomor rekening di nama akun TB berakhiran nomor rekening di RK. Kalau nama akun TB tidak
 *  memuat nomor dan di unit itu hanya ada satu rekening bank tersebut yang belum terpasang, itu yang dipakai.
 *  Pasangan bisa dipaksa lewat tab Map_Bank_Rekening (Unit | COA | Bank | Rekening | Catatan) di Sheet ini;
 *  isi Rekening dengan ABAIKAN untuk akun yang tidak perlu direkon.
 *
 *  Pasang: tambah satu baris di doPost (Code.gs), sesudah authGuard:
 *    case 'rekonBank': return out(rekonBank_(req, user));
 *  Jalankan rekonBankCekAkses() sekali dari editor (memberi izin membaca Sheet Cashflow), lalu deploy New version.
 */

var REKON_BANK = {
  CASHFLOW_SS_ID: '1r1kjsqf5Xcxzj9ys7Mq-_u1ZsjVlQPU48Evf4Dr7FpY', // bisa diganti lewat Script Property CASHFLOW_SS_ID
  RK_TAB: 'Saldo_Rekening_Bulanan',
  MAP_TAB: 'Map_Bank_Rekening',
  TOL: 1
};

/** Jalankan sekali dari editor: memberi izin dan mengecek tab RK terbaca. */
function rekonBankCekAkses() {
  var ss = rbCashflowSS_();
  var sh = ss.getSheetByName(REKON_BANK.RK_TAB);
  if (!sh) throw new Error('Tab ' + REKON_BANK.RK_TAB + ' belum ada di Sheet Cashflow.');
  Logger.log('OK: ' + (sh.getLastRow() - 1) + ' baris RK terbaca dari ' + ss.getName());
}

/** Opsional: buat tab Map_Bank_Rekening (kosong) di Sheet Checklist. */
function rekonBankSetup() {
  var ss = SpreadsheetApp.getActive();
  if (ss.getSheetByName(REKON_BANK.MAP_TAB)) return;
  var sh = ss.insertSheet(REKON_BANK.MAP_TAB);
  sh.getRange(1, 1, 1, 5).setValues([['Unit', 'COA', 'Bank', 'Rekening', 'Catatan']]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange('B:D').setNumberFormat('@');
}

function rekonBank_(req, user) {
  try { return rbRun_(req, user); }
  catch (e) { return { ok: false, err: String(e && e.message || e) }; }
}

function rbRun_(req, user) {
  var period = String(req.period || '').trim();
  if (!/^\d{4}-\d{2}$/.test(period)) return { ok: false, err: 'PERIOD' };

  var rk = rbReadRk_(period);
  var tbAt = {};
  var tbs = rbReadTb_(period, tbAt);
  var override = rbReadMap_();
  var known = rbKnownUnits_();
  Object.keys(tbs).forEach(function (u) { known[u] = true; });

  // rekening RK per unit (hanya unit yang ada di Closing)
  var rkByUnit = {};
  rk.rows.forEach(function (r) {
    if (!known[r.unit]) return;
    (rkByUnit[r.unit] = rkByUnit[r.unit] || []).push(r);
  });

  var units = {};
  Object.keys(rkByUnit).forEach(function (u) { units[u] = true; });
  Object.keys(tbs).forEach(function (u) { units[u] = true; });

  var out = [];
  Object.keys(units).sort().forEach(function (u) {
    var rks = rkByUnit[u] || [];
    var acc = tbs[u];
    if (!acc) {
      rks.forEach(function (r) {
        out.push(rbLine_(u, r.bank, r.rek, '', '', null, 'TB BELUM DI-UPLOAD', 'Upload TB unit ini di menu AR atau IA.'));
      });
      return;
    }
    var banks = rbTbBanks_(acc, u, override);
    var used = {};
    // 1) pasangan dari tab Map_Bank_Rekening
    banks.forEach(function (b) {
      if (!b.forceRek) return;
      var hit = rks.filter(function (r) { return !used[r.key] && r.bank === b.bank && rbDigits_(r.rek) === rbDigits_(b.forceRek); })[0];
      if (hit) { b.rk = hit; used[hit.key] = true; }
    });
    // 2) nomor rekening: akhiran terpanjang yang cocok
    banks.forEach(function (b) {
      if (b.rk || b.forceRek || !b.digits) return;
      var best = null;
      rks.forEach(function (r) {
        if (used[r.key] || r.bank !== b.bank || !r.digits) return;
        if (b.digits.slice(-r.digits.length) === r.digits && (!best || r.digits.length > best.digits.length)) best = r;
      });
      if (best) { b.rk = best; used[best.key] = true; }
    });
    // 3) nama akun tanpa nomor: satu-satunya rekening bank itu yang tersisa
    banks.forEach(function (b) {
      if (b.rk || b.forceRek || b.digits) return;
      var left = rks.filter(function (r) { return !used[r.key] && r.bank === b.bank; });
      var sameBank = banks.filter(function (x) { return !x.rk && !x.digits && !x.forceRek && x.bank === b.bank; });
      if (left.length === 1 && sameBank.length === 1) { b.rk = left[0]; used[left[0].key] = true; }
    });

    banks.forEach(function (b) {
      if (b.rk) {
        var r = b.rk;
        var sel = rbRound_(b.end - r.saldo);
        var ket = [];
        if (b.digits === '' && !b.forceRek) ket.push('Dipasangkan karena hanya satu rekening ' + b.bank + ' di unit ini.');
        if (r.rkSelisih !== null && Math.abs(r.rkSelisih) > REKON_BANK.TOL) ket.push('RK sendiri belum cocok (saldo hitung vs saldo file), cek RK.');
        var st;
        if (!r.final) {
          st = 'RK BELUM LENGKAP';
          ket.unshift('Data RK baru s.d. ' + (r.tgl || 'tanggal tidak tercatat') + '.');
        } else {
          st = Math.abs(sel) <= REKON_BANK.TOL ? 'SAMA' : 'BELUM SAMA';
        }
        out.push(rbLine_(u, b.bank, r.rek, b.coa, b.name, sel, st, ket.join(' ')));
      } else if (Math.abs(b.end) <= REKON_BANK.TOL) {
        out.push(rbLine_(u, b.bank, '', b.coa, b.name, 0, 'SAMA', 'Saldo TB 0 dan tidak ada di RK.'));
      } else {
        out.push(rbLine_(u, b.bank, '', b.coa, b.name, null, 'TIDAK ADA DI RK',
          b.forceRek ? 'Rekening di Map_Bank_Rekening tidak ditemukan di RK bulan ini.' : 'Rekening ini tidak ketemu di RK. Pasangkan lewat tab Map_Bank_Rekening kalau perlu.'));
      }
    });
    rks.forEach(function (r) {
      if (used[r.key]) return;
      if (Math.abs(r.saldo) <= REKON_BANK.TOL) {
        out.push(rbLine_(u, r.bank, r.rek, '', '', 0, 'SAMA', 'Saldo RK 0 dan tidak ada akun di TB.'));
      } else {
        out.push(rbLine_(u, r.bank, r.rek, '', '', null, 'TIDAK ADA DI TB', 'Tidak ada akun bank di TB yang cocok dengan rekening ini.'));
      }
    });
  });

  var sum = {};
  out.forEach(function (l) { sum[l.status] = (sum[l.status] || 0) + 1; });
  return {
    ok: true, period: period, lines: out, summary: sum,
    rk: { rows: rk.rows.length, final: rk.allFinal, updated: rk.updated }, tbAt: tbAt,
    by: user && user.name
  };
}

/* ---------- baca data ---------- */

function rbCashflowSS_() {
  var id = PropertiesService.getScriptProperties().getProperty('CASHFLOW_SS_ID') || REKON_BANK.CASHFLOW_SS_ID;
  return SpreadsheetApp.openById(id);
}

function rbReadRk_(period) {
  var sh = rbCashflowSS_().getSheetByName(REKON_BANK.RK_TAB);
  if (!sh) throw new Error('RK_TAB: tab ' + REKON_BANK.RK_TAB + ' belum ada di Sheet Cashflow');
  var v = sh.getDataRange().getValues();
  var h = v[0].map(function (x) { return String(x).trim().toLowerCase(); });
  function c(name) { var i = h.indexOf(name.toLowerCase()); if (i < 0) throw new Error('RK_TAB: kolom ' + name + ' tidak ada'); return i; }
  var iB = c('Bulan'), iU = c('Unit'), iBk = c('Bank'), iR = c('Rekening'), iS = c('Saldo_Akhir'),
      iSR = h.indexOf('selisih_rk'), iT = h.indexOf('tanggal_terakhir'), iF = c('Final'), iD = h.indexOf('diperbarui');
  var rows = [], allFinal = true, updated = '';
  for (var i = 1; i < v.length; i++) {
    var r = v[i];
    if (rbPer_(r[iB]) !== period || !r[iU]) continue;
    var saldo = rbNum_(r[iS]);
    if (saldo === null) continue;
    var fin = r[iF] === true || String(r[iF]).toUpperCase() === 'TRUE';
    if (!fin) allFinal = false;
    var rek = String(r[iR]).trim();
    var row = {
      unit: String(r[iU]).trim().toUpperCase(), bank: rbBank_(r[iBk]), rek: rek, digits: rbDigits_(rek),
      saldo: saldo, rkSelisih: iSR >= 0 ? rbNum_(r[iSR]) : null,
      tgl: iT >= 0 ? rbDate_(r[iT]) : '', final: fin
    };
    row.key = row.unit + '|' + row.bank + '|' + rek;
    rows.push(row);
    if (iD >= 0) { var d = rbDate_(r[iD], true); if (d > updated) updated = d; }
  }
  if (!rows.length) throw new Error('RK_KOSONG: belum ada saldo RK bulan ' + period + ' di Sheet Cashflow');
  return { rows: rows, allFinal: allFinal, updated: updated };
}

/** Payload TB per unit untuk periode ini: { UNIT: {coa: {name, end, ...}} } */
function rbReadTb_(period, tbAt) {
  var sh = SpreadsheetApp.getActive().getSheetByName('Files');
  var n = sh.getLastRow();
  if (n < 2) return {};
  var v = sh.getRange(2, 1, n - 1, 8).getValues();
  var parts = {};
  v.forEach(function (r) {
    if (rbPer_(r[0]) !== period || r[2] !== 'tb' || r[7] === '' || r[7] == null || r[6] === 'META') return;
    (parts[r[1]] = parts[r[1]] || []).push([Number(r[6]), String(r[7])]);
    if (tbAt) tbAt[String(r[1]).toUpperCase()] = rbDate_(r[5], true);
  });
  var out = {};
  Object.keys(parts).forEach(function (u) {
    var s = parts[u].sort(function (a, b) { return a[0] - b[0]; }).map(function (p) { return p[1]; }).join('');
    try { out[String(u).toUpperCase()] = JSON.parse(s).accounts || {}; } catch (e) { /* payload rusak: lewati unit */ }
  });
  return out;
}

function rbReadMap_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(REKON_BANK.MAP_TAB);
  var m = {};
  if (!sh || sh.getLastRow() < 2) return m;
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
    if (!r[0] || !r[1]) return;
    m[String(r[0]).trim().toUpperCase() + '|' + String(r[1]).trim()] = { bank: r[2] ? rbBank_(r[2]) : '', rek: String(r[3]).trim() };
  });
  return m;
}

/** Unit yang dikenal Closing (dari Map_Tender_COA), supaya unit RK di luar Closing tidak ikut. */
function rbKnownUnits_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Map_Tender_COA');
  var k = {};
  if (!sh || sh.getLastRow() < 2) return k;
  sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { if (r[0]) k[String(r[0]).trim().toUpperCase()] = true; });
  return k;
}

/** Akun bank di TB: 1110-xxxxx di luar 1110-10xxx (kas/clearance) yang namanya menyebut bank. */
function rbTbBanks_(acc, unit, override) {
  var out = [];
  Object.keys(acc).sort().forEach(function (coa) {
    if (!/^1110-\d{5}$/.test(coa) || /^1110-10/.test(coa)) return;
    var a = acc[coa] || {};
    var name = String(a.name || '');
    var ov = override[unit + '|' + coa];
    if (ov && String(ov.rek).toUpperCase() === 'ABAIKAN') return;
    var bank = (ov && ov.bank) || rbBank_(name);
    if (!bank) return;
    out.push({
      coa: coa, name: name, bank: bank, digits: rbDigits_(name),
      end: Number(a.end) || 0, forceRek: ov && ov.rek ? ov.rek : ''
    });
  });
  return out;
}

/* ---------- util ---------- */

function rbLine_(unit, bank, rek, coa, name, selisih, status, ket) {
  return { unit: unit, bank: bank, rek: rbMask_(rek), coa: coa, name: rbMaskName_(name), selisih: selisih, status: status, ket: ket || '' };
}
/** Nomor rekening hanya tampil 4 digit terakhir. */
function rbMask_(rek) {
  var d = rbDigits_(rek);
  return d ? '…' + d.slice(-4) : String(rek || '');
}
function rbMaskName_(name) {
  return String(name || '').replace(/\d[\d\- ]{5,}\d/g, function (m) { var d = m.replace(/\D/g, ''); return '…' + d.slice(-4); });
}
function rbBank_(s) {
  var t = String(s || '').toUpperCase();
  var m = t.match(/\b(BCA|BNI|BRI|BSI|BTN|DKI|CIMB|PANIN|MANDIRI|MDR)\b/);
  if (!m) return '';
  return (m[1] === 'MANDIRI') ? 'MDR' : m[1];
}
/** Digit nomor rekening. Untuk RK ("2894 PLSMM", "062") ambil digit di awal; untuk nama TB semua digit. */
function rbDigits_(s) {
  var t = String(s == null ? '' : s).trim();
  var lead = t.match(/^\d+/);
  if (lead) return lead[0];
  return t.replace(/\D/g, '');
}
function rbNum_(v) {
  if (v === '' || v == null) return null;
  var n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return isNaN(n) ? null : n;
}
function rbRound_(n) { return Math.round(n * 100) / 100; }
function rbPer_(v) {
  return (v instanceof Date) ? Utilities.formatDate(v, 'Asia/Jakarta', 'yyyy-MM') : String(v).trim().slice(0, 7);
}
function rbDate_(v, withTime) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Jakarta', withTime ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  return String(v || '').trim();
}
