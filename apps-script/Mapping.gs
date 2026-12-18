/**
 * Tambah artikel payment (tender) baru ke sheet Map_Tender_COA dari web app.
 * Dipanggil dari doPost untuk action 'addMapping'. Semua user yang sudah login boleh.
 *
 * body: { unit, tenderNo, tenderName, coa, coaDesc, thr }
 * who : nama user yang login (dari pengecekan token di Code.gs)
 */
var MAP_SHEET = 'Map_Tender_COA';

function addMapping_(body, who) {
  var unit = String(body.unit || '').trim();
  var no = Number(body.tenderNo);
  var name = String(body.tenderName || '').trim().slice(0, 100);
  var coa = String(body.coa || '').trim();
  var desc = String(body.coaDesc || '').trim().slice(0, 100);
  var thr = (body.thr === '' || body.thr == null) ? '' : Number(body.thr);

  if (!unit || !isFinite(no) || no <= 0) return { ok: false, err: 'DATA_TIDAK_LENGKAP' };
  if (!/^\d{4}-\d{3,6}$/.test(coa)) return { ok: false, err: 'COA_TIDAK_VALID' };
  if (thr !== '' && (!isFinite(thr) || thr < 0 || thr > 365)) return { ok: false, err: 'BATAS_HARI_TIDAK_VALID' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = mapSS_().getSheetByName(MAP_SHEET);
    if (!sh) return { ok: false, err: 'SHEET_MAPPING_TIDAK_ADA' };
    var data = sh.getDataRange().getValues();
    var head = data[0].map(function (h) { return String(h).trim(); });
    var col = {};
    head.forEach(function (h, i) { col[h] = i; });
    ['No', 'Unit', 'Tender_No', 'Tender_Name', 'COA_Account'].forEach(function (h) {
      if (col[h] == null) throw new Error('Kolom ' + h + ' tidak ada di ' + MAP_SHEET);
    });

    var maxNo = 0;
    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      if (String(row[col.Unit]).trim() === unit && Number(row[col.Tender_No]) === no) {
        return { ok: false, err: 'SUDAH_ADA' };
      }
      var n = Number(row[col.No]);
      if (isFinite(n) && n > maxNo) maxNo = n;
    }

    var out = head.map(function () { return ''; });
    out[col.No] = maxNo + 1;
    out[col.Unit] = unit;
    out[col.Tender_No] = no;
    out[col.Tender_Name] = name;
    out[col.COA_Account] = coa;
    if (col.COA_Description != null) out[col.COA_Description] = desc;
    if (col.Recon_Type != null) out[col.Recon_Type] = 'TB_MATCH';
    if (col.Threshold_Days != null) out[col.Threshold_Days] = thr;
    if (col.Notes != null) out[col.Notes] = 'Ditambah via web oleh ' + (who || '?') + ' ' +
      Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm');
    sh.appendRow(out);
    return { ok: true, no: maxNo + 1 };
  } finally {
    lock.releaseLock();
  }
}

/* Spreadsheet data: sama dengan yang dipakai Code.gs.
   Kalau Code.gs memakai SpreadsheetApp.openById('...'), isi Script Property SS_ID dengan ID itu. */
function mapSS_() {
  var id = PropertiesService.getScriptProperties().getProperty('SS_ID') ||
           PropertiesService.getScriptProperties().getProperty('AUTH_SS_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}
