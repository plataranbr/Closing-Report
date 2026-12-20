/**
 * Auth.gs — login username + password untuk Closing Checklist (IA & AR).
 *
 * Tempel file ini sebagai file BARU di proyek Apps Script (File > + > Script, beri nama "Auth").
 * Semua file .gs dalam satu proyek berbagi fungsi, jadi Code.gs lama bisa memanggil fungsi di sini.
 *
 * Isi:
 *  - Password disimpan sebagai hash PBKDF2-HMAC-SHA256 dengan salt acak per user (tidak pernah teks asli).
 *  - Akun dikunci 15 menit setelah 5 kali salah password.
 *  - Sesi biasa 8 jam; "Ingat saya" 30 hari. Token disimpan di sheet sebagai hash, bisa dicabut.
 *  - Peran dicek di server: tutup/buka periode & hapus data hanya ADMIN; approve hanya BK/ADMIN.
 *  - Satu user boleh punya lebih dari satu role, dipisah koma di kolom role (misal AR,BK).
 *  - Daftar nama user tidak lagi bisa diambil tanpa login (action 'users' ditolak).
 *  - User dengan password sementara wajib ganti password saat pertama masuk.
 *
 * Langkah pasang ada di apps-script/README-login.md.
 */

var AUTH = {
  USERS_SHEET: 'Auth_Users',
  SESS_SHEET: 'Auth_Sessions',
  ITER: 2000,            // putaran hash; disimpan per password, boleh diubah nanti
  MAX_FAIL: 5,           // salah berturut-turut sebelum dikunci
  LOCK_MIN: 15,          // lama kunci (menit)
  SESSION_HOURS: 8,      // sesi tanpa "Ingat saya"
  REMEMBER_DAYS: 30,     // sesi dengan "Ingat saya"
  MIN_PASSWORD: 8,
  CACHE_SEC: 300,        // cek token di-cache 5 menit agar tidak baca sheet tiap request
  // action yang dibatasi peran. Action lain cukup login.
  ACTION_ROLES: {
    closePeriod: ['ADMIN'],
    reopenPeriod: ['ADMIN'],
    clearData: ['ADMIN'],
    bkApprove: ['BK', 'ADMIN']
  }
};

var AUTH_USER_HEADERS = ['username', 'display_name', 'role', 'active', 'must_change',
  'password_hash', 'failed_count', 'locked_until', 'new_password', 'updated_at'];
var AUTH_SESS_HEADERS = ['token_hash', 'username', 'created_at', 'expires_at', 'remember', 'revoked_at'];

/* ================= Dipanggil dari doPost ================= */

/** Menangani action login/logout/changePassword/users. Mengembalikan objek jawaban, atau null jika bukan action auth. */
function authHandle(body) {
  switch (body && body.action) {
    case 'login': return authLogin_(body);
    case 'logout': return authLogout_(body);
    case 'changePassword': return authChangePassword_(body);
    case 'users': return { ok: false, err: 'GONE' }; // daftar nama tidak dibuka lagi
    default: return null;
  }
}

/** Cek token + peran untuk action lain. Mengembalikan {username, name, role}; melempar Error('AUTH' | 'FORBIDDEN' | 'MUST_CHANGE'). */
function authGuard(body) {
  var user = authCheck_(body && body.token);
  if (user.mustChange) throw new Error('MUST_CHANGE');
  var mine = authRoles_(user.role);
  var allowed = AUTH.ACTION_ROLES[body.action];
  var role = user.role;
  if (allowed) {
    var hit = allowed.filter(function (r) { return mine.indexOf(r) >= 0; });
    if (!hit.length) throw new Error('FORBIDDEN');
    role = hit[0]; // Code.gs lama memeriksa user.role === 'ADMIN' / 'BK', jadi kirim role yang cocok
  }
  return { username: user.username, name: user.name, role: role, roles: mine };
}

/** Role boleh lebih dari satu, dipisah koma: "AR,BK" -> ['AR','BK']. */
function authRoles_(v) {
  var out = [];
  String(v || '').toUpperCase().split(/[,;\s]+/).forEach(function (r) {
    if (r && out.indexOf(r) < 0) out.push(r);
  });
  return out;
}

function authJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ================= Login / logout / ganti password ================= */

function authLogin_(body) {
  var username = String(body.username || '').trim();
  var password = String(body.password || '');
  if (!username || !password) return { ok: false, err: 'BAD' };

  var found = authFindUser_(username);
  if (!found || !found.u.active || !found.u.password_hash) {
    authHash_(password, authSalt_(), AUTH.ITER); // samakan waktu jawab agar username tidak bisa ditebak
    return { ok: false, err: 'BAD' };
  }
  var now = Date.now();
  var lockedUntil = authTime_(found.u.locked_until);
  if (lockedUntil > now) return { ok: false, err: 'LOCKED', minutes: Math.ceil((lockedUntil - now) / 60000) };

  var good = authVerify_(password, found.u.password_hash);

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    found = authFindUser_(username); // baca ulang di dalam kunci
    var sh = found.sheet, r = found.row, col = found.col;
    if (!good) {
      var fails = (Number(found.u.failed_count) || 0) + 1;
      if (fails >= AUTH.MAX_FAIL) {
        sh.getRange(r, col.failed_count).setValue(0);
        sh.getRange(r, col.locked_until).setValue(new Date(now + AUTH.LOCK_MIN * 60000));
        return { ok: false, err: 'LOCKED', minutes: AUTH.LOCK_MIN };
      }
      sh.getRange(r, col.failed_count).setValue(fails);
      return { ok: false, err: 'BAD' };
    }
    sh.getRange(r, col.failed_count).setValue(0);
    sh.getRange(r, col.locked_until).setValue('');
    authPruneSessions_();
    var s = authNewSession_(found.u.username, !!body.remember);
    return { ok: true, token: s.token, expiresAt: s.expiresAt, name: found.u.display_name || found.u.username,
      role: found.u.role, mustChange: !!found.u.must_change };
  } finally {
    lock.releaseLock();
  }
}

function authLogout_(body) {
  var token = String(body.token || '');
  if (!token) return { ok: true };
  var h = authSha256Hex_(token);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS);
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (v[i][0] === h && !v[i][5]) sh.getRange(i + 1, 6).setValue(new Date());
    }
  } finally { lock.releaseLock(); }
  CacheService.getScriptCache().remove('as_' + h);
  return { ok: true };
}

function authChangePassword_(body) {
  var user;
  try { user = authCheck_(body.token); } catch (e) { return { ok: false, err: 'AUTH' }; }
  var oldPw = String(body.oldPassword || ''), newPw = String(body.newPassword || '');
  if (newPw.length < AUTH.MIN_PASSWORD) return { ok: false, err: 'SHORT', min: AUTH.MIN_PASSWORD };
  if (newPw === oldPw) return { ok: false, err: 'SAME' };
  var found = authFindUser_(user.username);
  if (!found || !authVerify_(oldPw, found.u.password_hash)) return { ok: false, err: 'OLD_WRONG' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    found = authFindUser_(user.username);
    authWritePassword_(found, newPw);
    authRevokeUser_(user.username);
    var s = authNewSession_(user.username, user.remember);
    return { ok: true, token: s.token, expiresAt: s.expiresAt, name: user.name, role: user.role };
  } finally { lock.releaseLock(); }
}

/* ================= Sesi ================= */

function authNewSession_(username, remember) {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  var now = Date.now();
  var exp = now + (remember ? AUTH.REMEMBER_DAYS * 86400000 : AUTH.SESSION_HOURS * 3600000);
  authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS)
    .appendRow([authSha256Hex_(token), username, new Date(now), new Date(exp), remember ? 'TRUE' : 'FALSE', '']);
  return { token: token, expiresAt: exp };
}

/** Mengembalikan {username, name, role, mustChange, remember, exp} atau melempar Error('AUTH'). */
function authCheck_(token) {
  token = String(token || '');
  if (!token) throw new Error('AUTH');
  var h = authSha256Hex_(token), now = Date.now();
  var cache = CacheService.getScriptCache();
  var hit = cache.get('as_' + h);
  if (hit) {
    var c = JSON.parse(hit);
    if (c.exp > now) return c;
  }
  var v = authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS).getDataRange().getValues();
  var sess = null;
  for (var i = 1; i < v.length; i++) {
    if (v[i][0] === h) { sess = v[i]; break; }
  }
  if (!sess || sess[5] || authTime_(sess[3]) <= now) throw new Error('AUTH');
  var found = authFindUser_(sess[1]);
  if (!found || !found.u.active) throw new Error('AUTH');
  var user = {
    username: found.u.username, name: found.u.display_name || found.u.username, role: found.u.role,
    mustChange: !!found.u.must_change, remember: String(sess[4]).toUpperCase() === 'TRUE', exp: authTime_(sess[3])
  };
  var ttl = Math.min(AUTH.CACHE_SEC, Math.floor((user.exp - now) / 1000));
  if (ttl > 0) cache.put('as_' + h, JSON.stringify(user), ttl);
  return user;
}

/** Cabut semua sesi seorang user. Bisa dijalankan dari editor lewat authRevokeUserFromEditor. */
function authRevokeUser_(username) {
  var sh = authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS);
  var v = sh.getDataRange().getValues(), cache = CacheService.getScriptCache(), key = String(username).toLowerCase();
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][1]).toLowerCase() === key && !v[i][5]) {
      sh.getRange(i + 1, 6).setValue(new Date());
      cache.remove('as_' + v[i][0]);
    }
  }
}

/** Hapus baris sesi yang sudah habis/dicabut lebih dari 7 hari. Dipanggil saat login (di dalam kunci). */
function authPruneSessions_() {
  var sh = authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS);
  var v = sh.getDataRange().getValues();
  if (v.length < 2) return;
  var cutoff = Date.now() - 7 * 86400000;
  var keep = v.slice(1).filter(function (r) {
    var end = r[5] ? authTime_(r[5]) : authTime_(r[3]);
    return end > cutoff;
  });
  if (keep.length === v.length - 1) return;
  sh.getRange(2, 1, v.length - 1, v[0].length).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, v[0].length).setValues(keep);
}

/* ================= Password ================= */

function authWritePassword_(found, password) {
  var sh = found.sheet, r = found.row, col = found.col;
  sh.getRange(r, col.password_hash).setValue(authHash_(password, authSalt_(), AUTH.ITER));
  sh.getRange(r, col.failed_count).setValue(0);
  sh.getRange(r, col.locked_until).setValue('');
  sh.getRange(r, col.must_change).setValue(false);
  sh.getRange(r, col.updated_at).setValue(new Date());
}

/** Format tersimpan: pbkdf2$<iter>$<salt base64>$<hash base64> */
function authHash_(password, saltBytes, iter) {
  var dk = authPbkdf2_(Utilities.newBlob(password).getBytes(), saltBytes, iter);
  return 'pbkdf2$' + iter + '$' + Utilities.base64Encode(saltBytes) + '$' + Utilities.base64Encode(dk);
}

function authVerify_(password, stored) {
  var p = String(stored || '').split('$');
  if (p.length !== 4 || p[0] !== 'pbkdf2') return false;
  var calc = authHash_(password, Utilities.base64Decode(p[2]), Number(p[1]));
  return authEq_(calc, String(stored));
}

/** PBKDF2-HMAC-SHA256, satu blok (32 byte). */
function authPbkdf2_(pwBytes, saltBytes, iter) {
  var u = Utilities.computeHmacSha256Signature(saltBytes.concat([0, 0, 0, 1]), pwBytes);
  var t = u.slice();
  for (var i = 1; i < iter; i++) {
    u = Utilities.computeHmacSha256Signature(u, pwBytes);
    for (var j = 0; j < t.length; j++) t[j] ^= u[j];
  }
  return t;
}

function authSalt_() {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + Utilities.getUuid() + Date.now()).slice(0, 16);
}

function authSha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
}

function authEq_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ================= Sheet ================= */

function authSS_() {
  var id = PropertiesService.getScriptProperties().getProperty('AUTH_SS_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Isi Script Property AUTH_SS_ID dengan ID spreadsheet data Closing Checklist.');
  return ss;
}

function authSheet_(name, headers) {
  var ss = authSS_(), sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function authFindUser_(username) {
  var sh = authSheet_(AUTH.USERS_SHEET, AUTH_USER_HEADERS);
  var v = sh.getDataRange().getValues(), head = v[0], col = {};
  head.forEach(function (h, i) { col[String(h).trim()] = i + 1; });
  var key = String(username).trim().toLowerCase();
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][col.username - 1]).trim().toLowerCase() !== key) continue;
    var u = {};
    AUTH_USER_HEADERS.forEach(function (h) { u[h] = col[h] ? v[i][col[h] - 1] : ''; });
    u.username = String(u.username).trim();
    u.role = authRoles_(u.role).join(',');
    u.active = u.active === true || String(u.active).toUpperCase() === 'TRUE';
    u.must_change = u.must_change === true || String(u.must_change).toUpperCase() === 'TRUE';
    return { sheet: sh, row: i + 1, col: col, u: u };
  }
  return null;
}

function authTime_(x) {
  if (!x) return 0;
  if (x instanceof Date) return x.getTime();
  var t = new Date(x).getTime();
  return isNaN(t) ? 0 : t;
}

/* ================= Dijalankan admin dari editor ================= */

/** 1x saja: buat tab Auth_Users dan Auth_Sessions. */
function authSetupSheets() {
  authSheet_(AUTH.USERS_SHEET, AUTH_USER_HEADERS);
  authSheet_(AUTH.SESS_SHEET, AUTH_SESS_HEADERS);
  Logger.log('Tab ' + AUTH.USERS_SHEET + ' dan ' + AUTH.SESS_SHEET + ' siap.');
}

/**
 * Isi kolom new_password di Auth_Users (password sementara), lalu jalankan fungsi ini.
 * Password di-hash, kolom new_password dikosongkan, user wajib ganti password saat masuk pertama,
 * dan semua sesi lama user itu dicabut.
 */
function authSetPasswordsFromSheet() {
  var sh = authSheet_(AUTH.USERS_SHEET, AUTH_USER_HEADERS);
  var v = sh.getDataRange().getValues(), done = [], skipped = [];
  var col = {};
  v[0].forEach(function (h, i) { col[String(h).trim()] = i + 1; });
  for (var i = 1; i < v.length; i++) {
    var pw = String(v[i][col.new_password - 1] || '');
    var name = String(v[i][col.username - 1] || '').trim();
    if (!pw || !name) continue;
    if (pw.length < AUTH.MIN_PASSWORD) { skipped.push(name + ' (kurang dari ' + AUTH.MIN_PASSWORD + ' karakter)'); continue; }
    var found = authFindUser_(name);
    authWritePassword_(found, pw);
    sh.getRange(i + 1, col.must_change).setValue(true);
    sh.getRange(i + 1, col.new_password).setValue('');
    authRevokeUser_(name);
    done.push(name);
  }
  Logger.log('Password diset: ' + (done.join(', ') || '-'));
  if (skipped.length) Logger.log('Dilewati: ' + skipped.join(', '));
}

/** Cabut semua sesi satu user: ganti USERNAME di bawah, jalankan, lalu kembalikan. */
function authRevokeUserFromEditor() {
  var USERNAME = '';
  if (!USERNAME) throw new Error('Isi USERNAME dulu di dalam fungsi ini.');
  authRevokeUser_(USERNAME);
  Logger.log('Semua sesi ' + USERNAME + ' dicabut.');
}

/** Uji kecepatan hash di akun Apps Script ini (lihat Log). Login sebaiknya di bawah ~2 detik. */
function authBenchmark() {
  var t = Date.now();
  authHash_('contoh-password', authSalt_(), AUTH.ITER);
  Logger.log(AUTH.ITER + ' putaran: ' + (Date.now() - t) + ' ms');
}

/** SEKALI SAJA: salin user dari tab Users ke Auth_Users dengan password sementara acak.
 *  Hasilnya (username : password) muncul di Log. Bagikan ke masing-masing; wajib ganti saat login pertama. */
function authImportFromUsers() {
  var src = authSS_().getSheetByName('Users').getDataRange().getValues();
  var sh = authSheet_(AUTH.USERS_SHEET, AUTH_USER_HEADERS);
  var have = {};
  sh.getDataRange().getValues().slice(1).forEach(function (r) { have[String(r[0]).trim().toLowerCase()] = 1; });
  var rows = [], list = [], skip = [];
  for (var i = 1; i < src.length; i++) {
    var name = String(src[i][0] || '').trim();
    if (!name) continue;
    var active = src[i][4] === true || String(src[i][4]).toUpperCase() === 'TRUE';
    var username = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!username || have[username]) { skip.push(name); continue; }
    have[username] = 1;
    var pw = active ? authTempPw_() : '';
    rows.push([username, name, String(src[i][1] || '').trim().toUpperCase(), active, false, '', 0, '', pw, '']);
    if (active) list.push(username + ' : ' + pw);
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, AUTH_USER_HEADERS.length).setValues(rows);
  authSetPasswordsFromSheet();
  Logger.log('Password sementara:\n' + list.join('\n'));
  if (skip.length) Logger.log('Dilewati (sudah ada / nama kosong): ' + skip.join(', '));
}
function authTempPw_() {
  var c = 'abcdefghjkmnpqrstuvwxyz23456789', s = '';
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Date.now());
  for (var i = 0; i < 10; i++) s += c.charAt(((b[i] + 256) % 256) % c.length);
  return s;
}
