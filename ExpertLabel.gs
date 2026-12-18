/**
 * ExpertLabel.gs (v2)  —  โหมดผู้เชี่ยวชาญ (Expert Labeling) สำหรับ HomeSafe NST
 * ---------------------------------------------------------------------------
 * ไฟล์ใหม่ทั้งหมด ไม่แก้ฟังก์ชันเดิม (doGet/doPost/setupSystem/getTargetFolder/checkPin ...)
 * เชื่อมกับของเดิมด้วย 2 บรรทัดที่ต้นฟังก์ชัน doPost เท่านั้น — ต้องอยู่ "ก่อน" การตรวจ PIN:
 *
 *     var expertRes = routeExpertPost_(e);
 *     if (expertRes) return expertRes;
 *
 * หลักการ
 *  1) ไม่มีรหัสผ่านใน index.html และ "ไม่มีรหัสผ่านของผู้ใช้ในไฟล์นี้เลย" — ผู้ดูแลตั้งผ่านหน้าเว็บ
 *     เก็บเป็น SHA-256(salt+password) ใน Script Properties เท่านั้น
 *  2) ตัวตนผู้ใช้อ่านจาก token เท่านั้น — ไม่เชื่อ expert_id / username ที่ client ส่งมานอก login
 *  3) Blinding — endpoint ของผู้เชี่ยวชาญไม่แตะชีต "Data" ของเกม, ไม่ส่ง room_type / view_group / house_id,
 *     ส่งเฉพาะกรอบของเจ้าของ token และสถานะของตัวเอง
 *  4) ไม่มี endpoint ลบภาพ — ผู้ดูแลทำได้แค่ "ซ่อน" (active=FALSE)
 *  5) ชื่อทั้งหมดขึ้นต้นด้วย xl / XL_ เพื่อไม่ชนกับโค้ดเดิม
 *
 * ติดตั้ง: ดูข้อความที่ส่งพร้อมไฟล์ (วางไฟล์ → เพิ่ม router → ใส่รหัสชั่วคราว → รัน setupExpertAccounts() →
 * ลบบล็อกรหัสชั่วคราว → Deploy เป็น New version ของ deployment เดิม)
 */

// ============================ ค่าคงที่ / คอนฟิก ============================
var XL_MIN_BOX = 0.002;              // กรอบเล็กสุด (สัดส่วน 0–1) กันค่าขยะ — ขั้นต่ำฝั่งหน้าจอตั้งแยกที่ client
var XL_MAX_LABELS = 60;
var XL_MAX_NOTE = 500;
var XL_MAX_DELTA_SEC = 3600;
var XL_TOKEN_TTL_EXPERT = 21600;     // 6 ชม. (เพดาน CacheService)
var XL_TOKEN_TTL_ADMIN = 7200;       // 2 ชม.
var XL_MAX_FAILS = 5;                // ผิด 5 ครั้งภายใน 15 นาที → ล็อก 15 นาที
var XL_FAIL_WINDOW = 900;
var XL_IMAGE_FOLDER = 'PT_Expert_LabelImages';
var XL_MAX_BODY = 12 * 1024 * 1024;
var XL_MAX_IMAGE_B64 = 10 * 1024 * 1024;
var XL_IMG_LONG_EDGE_MAX = 2048;     // ภาพที่แอป AI เตรียมไว้: ด้านยาว 2048 px
var XL_IMG_LONG_EDGE_MIN = 1500;     // ต่ำกว่านี้ถือว่าผิดมาตรฐาน (ปฏิเสธเว้นแต่ผู้ดูแลยืนยัน)
var XL_PASSWORD_MIN = 4;
var XL_ADMIN_USERNAME = 'admin';

// slot คงที่: ADMIN + ผู้เชี่ยวชาญ 3 ช่อง (EXP3 = ผู้ตัดสิน) — รหัส EXPn คือ expert_id ในข้อมูลวิจัย ไม่เปลี่ยน
var XL_ACCOUNTS = {
  ADMIN: { role: 'admin',  label: 'ผู้ดูแลระบบ' },
  EXP1:  { role: 'expert', label: 'ผู้เชี่ยวชาญ 1' },
  EXP2:  { role: 'expert', label: 'ผู้เชี่ยวชาญ 2' },
  EXP3:  { role: 'expert', label: 'ผู้เชี่ยวชาญ 3 (ผู้ตัดสิน)' }
};

/**
 * หมวดอันตราย C01–C11 (v3, 18 ธ.ค. 2026) — สร้างจาก crosswalk Thai-HFHAT 44 ข้อ
 * def (EN) ต้องเป็นข้อความเดียวกับ prompt_v3 ของ AI (hazard-ai-bench) ทุกตัวอักษร; rule = กฎตัดสินขอบเขต (ไทย) สำหรับผู้เชี่ยวชาญ
 * !! ห้ามแก้ code/ความหมายหลังเริ่ม label; ถ้าแก้นิยามต้องเพิ่ม XL_CATEGORY_VERSION และบันทึกใน Methods
 */
var XL_CATEGORY_VERSION = 'v3-2026-12-18';   // ต้องตรงกับ prompt_v3 ของ AI (นิยาม EN ชุดเดียวกัน) ล็อกก่อนเริ่ม label
var XL_CATEGORIES = [
  { code: 'C01', th: 'พื้นลื่น/เปียก',
    def: 'Slippery or wet walking surface: water, soap or oil on the floor, or a smooth/glazed/polished surface that looks slippery, including the surface of steps',
    rule: 'ความลื่นของ "ผิว" เป็น C01 เสมอ แม้อยู่บนบันได · เปียกเฉพาะจุด = วาดกรอบ · ทั้งพื้นลื่น/เปียก = ใช้ "ทั้งภาพ"', show_def: true },
  { code: 'C02', th: 'พื้นต่างระดับ/ธรณีประตู/พื้นแตก',
    def: 'Single level change, raised threshold, kerb, or cracked/broken/uneven floor surface',
    rule: 'ต่างระดับ 1 ขั้น = C02 · ตั้งแต่ 2 ขั้นขึ้นไป = C08', show_def: true },
  { code: 'C03', th: 'สิ่งกีดขวาง/ทางเดินแคบ',
    def: 'Objects, furniture or appliances on the floor or protruding into the walking path or door swing, narrowing it (not cords, not rugs)',
    rule: 'เก้าอี้/เฟอร์นิเจอร์ที่ขวางทางเดิน = C03 (C09 ใช้เมื่อปัญหาคือไม่มั่นคงหรือสูงต่ำเกินไป ไม่ใช่ตำแหน่ง) · สายไฟ/สายยางบนพื้น = C10 · พรม/ผ้า = C04', show_def: true },
  { code: 'C04', th: 'พรม/เสื่อ/ผ้าบนพื้น',
    def: 'Loose rug, mat or cloth lying on the floor',
    rule: 'ผ้า เสื่อ พรม หรือพรมเช็ดเท้าที่วางบนพื้นทุกชนิด', show_def: true },
  { code: 'C05', th: 'แสงสว่างไม่เหมาะสม',
    def: 'Inadequate or excessive/glare lighting for the activity area',
    rule: 'ใช้ "ทั้งภาพ" · ภาพถ่ายมืดเพราะการเปิดรับแสงของกล้อง (ไม่ใช้แฟลช) ไม่ใช่หลักฐานเดี่ยวๆ ให้ติ๊ก "อนุมาน" หรือ "ตัดสินไม่ได้"', show_def: true },
  { code: 'C06', th: 'ไม่มีราวจับ/ราวบันได',
    def: 'Grab bar or handrail absent where one is expected (shower, toilet, stairs, steps)',
    rule: 'ไม่มีราวที่ควรมี = C06 (รวมบันได) · มีราวแต่ชำรุด/ไม่แข็งแรง = C08 · ใช้ "ทั้งภาพ" หรือกรอบรอบบริเวณอาบน้ำ/ส้วม/บันได', show_def: true },
  { code: 'C07', th: 'สุขภัณฑ์/การอาบน้ำไม่เหมาะสม',
    def: 'Toilet or bathing arrangement unsuitable: squat/pour-flush/non-seat toilet, seat too low/high, no shower seat (bucket bathing), toilet outside the house',
    rule: 'ถังน้ำที่ใช้อาบ/ตักเป็นระบบอาบน้ำ = C07 · ถังที่วางกีดทางเดิน = C03', show_def: true },
  { code: 'C08', th: 'บันได/ขั้นก้าว',
    def: 'Stairs (2 or more risers) that are steep, uneven in rise, narrow in tread, or in poor condition, including an unsound handrail',
    rule: 'ขั้นเดียว = C02 · ผิวบันไดลื่น = C01 · ไม่มีราว = C06', show_def: true },
  { code: 'C09', th: 'เฟอร์นิเจอร์/ที่เก็บของไม่มั่นคงหรือสูงต่ำไม่เหมาะ',
    def: 'Unstable furniture, or storage/seat at an unsuitable height (frequently used items outside knee-to-shoulder level)',
    rule: 'ใช้เมื่อปัญหาคือความมั่นคงหรือความสูง ไม่ใช่การกีดขวางทางเดิน (กีดขวาง = C03)', show_def: true },
  { code: 'C10', th: 'สายไฟ/สายยาง',
    def: 'Cords, cables or hoses lying on the floor or across a path',
    rule: 'สายบนพื้นหรือพาดทางเดินเป็น C10 ไม่ใช่ C03', show_def: true },
  { code: 'C11', th: 'อื่นๆ',
    def: 'Other fall hazard not listed (describe in note)',
    rule: 'ต้องระบุใน note', show_def: true }
];
var XL_OTHER_CODE = 'C11';           // ต้องกรอก note
var XL_SEVERITIES = [ { value: 1, th: 'ต่ำ' }, { value: 2, th: 'กลาง' }, { value: 3, th: 'สูง' } ];
var XL_EVIDENCE = ['visible', 'inferred'];   // ตรงกับ evidence ของ AI

var XL_SCHEMAS = {
  images: { name: 'LabelImages',
    cols: ['image_id', 'house_id', 'room_type', 'view_group', 'lens', 'image_url', 'sha256', 'width_px', 'height_px', 'active', 'added_at', 'added_by'],
    text: [1, 2, 3, 4, 5, 6, 7, 11, 12] },
  labels: { name: 'ExpertLabels',
    cols: ['label_id', 'image_id', 'expert_id', 'x', 'y', 'width', 'height', 'category', 'severity',
           'thai_specific', 'not_determinable', 'note', 'created_at', 'updated_at', 'whole_image', 'evidence'],
    text: [1, 2, 3, 8, 12, 13, 14, 16] },
  status: { name: 'ExpertImageStatus',
    cols: ['expert_id', 'image_id', 'status', 'no_hazard', 'time_spent_sec', 'submitted_at'],
    text: [1, 2, 3, 6] },
  audit: { name: 'ExpertAuditLog',
    cols: ['ts', 'actor', 'action', 'expert_id', 'image_id', 'detail'],
    text: [1, 2, 3, 4, 5, 6] }
};
var XL_IMG = { id: 0, house: 1, room: 2, group: 3, lens: 4, url: 5, sha: 6, w: 7, h: 8, active: 9, added: 10, by: 11 };

var XL_SHEET_CACHE_ = {};

// ================================ Router ===================================
function routeExpertPost_(e) {
  var payload;
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') return null;
    var raw = e.postData.contents;
    if (!/"action"\s*:\s*"expert_/.test(raw)) return null;
    if (raw.length > XL_MAX_BODY) return xlJson_({ ok: false, code: 'TOO_LARGE', error: 'ข้อมูลที่ส่งมีขนาดใหญ่เกินไป' });
    payload = JSON.parse(raw);
  } catch (err) {
    return null;
  }
  if (!payload || typeof payload.action !== 'string' || payload.action.indexOf('expert_') !== 0) return null;
  return xlHandle_(payload);
}

function xlJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function xlErr_(code, msg) {
  var e = new Error(msg);
  e.xlCode = code;
  return e;
}

function xlHandle_(p) {
  XL_SHEET_CACHE_ = {};
  try {
    var a = p.action;
    if (a === 'expert_login') return xlJson_(xlLogin_(p));
    if (a === 'expert_logout') return xlJson_(xlLogout_(p));
    if (a === 'expert_change_password') return xlJson_(xlChangePassword_(xlSession_(p, null, true), p));

    if (a.indexOf('expert_admin_') === 0) {
      var adm = xlSession_(p, 'admin');
      switch (a) {
        case 'expert_admin_progress':        return xlJson_(xlAdminProgress_());
        case 'expert_admin_users':           return xlJson_(xlAdminUsers_());
        case 'expert_admin_set_user':        return xlJson_(xlAdminSetUser_(adm, p));
        case 'expert_admin_set_user_active': return xlJson_(xlAdminSetUserActive_(adm, p));
        case 'expert_admin_list_images':     return xlJson_(xlAdminListImages_());
        case 'expert_admin_add_image':       return xlJson_(xlAdminAddImage_(adm, p));
        case 'expert_admin_bulk_meta':       return xlJson_(xlAdminBulkMeta_(adm, p));
        case 'expert_admin_set_active':      return xlJson_(xlAdminSetActive_(adm, p));
        case 'expert_admin_unlock':          return xlJson_(xlAdminUnlock_(adm, p));
        case 'expert_admin_export':          return xlJson_(xlAdminExport_(adm));
      }
      throw xlErr_('BAD_ACTION', 'ไม่รู้จักคำสั่งนี้');
    }

    switch (a) {
      case 'expert_list_images': return xlJson_(xlListImages_(xlSession_(p, 'expert')));
      case 'expert_get_image':   return xlJson_(xlGetImage_(xlSession_(p, 'expert'), p));
      case 'expert_save_draft':  return xlJson_(xlSave_(xlSession_(p, 'expert'), p, false));
      case 'expert_submit':      return xlJson_(xlSave_(xlSession_(p, 'expert'), p, true));
    }
    throw xlErr_('BAD_ACTION', 'ไม่รู้จักคำสั่งนี้');
  } catch (err) {
    if (err && err.xlCode) return xlJson_({ ok: false, code: err.xlCode, error: err.message });
    try { Logger.log('XL internal error: ' + (err && err.stack ? err.stack : err)); } catch (ignore) {}
    return xlJson_({ ok: false, code: 'INTERNAL', error: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่' });
  }
}

// ============================ Utilities ภายใน ================================
function xlNow_() { return new Date().toISOString(); }
function xlBool_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

function xlHex_(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i]; if (b < 0) b += 256;
    s += (b < 16 ? '0' : '') + b.toString(16);
  }
  return s;
}
function xlSha_(str) {
  return xlHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8));
}
function xlShaBytes_(bytes) {
  return xlHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
}
function xlEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= (a.charCodeAt(i) ^ b.charCodeAt(i));
  return d === 0;
}

function xlWithLock_(fn) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (err) { throw xlErr_('BUSY', 'ระบบกำลังประมวลผลหลายรายการ กรุณาลองใหม่อีกครั้ง'); }
  try { return fn(); } finally { lock.releaseLock(); }
}

function xlSheet_(key) {
  if (XL_SHEET_CACHE_[key]) return XL_SHEET_CACHE_[key];
  var sch = XL_SCHEMAS[key];
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(sch.name);
  if (!sh) {
    sh = ss.insertSheet(sch.name);
    sh.getRange(1, 1, 1, sch.cols.length).setValues([sch.cols]);
    sh.setFrozenRows(1);
    for (var i = 0; i < sch.text.length; i++) sh.getRange(1, sch.text[i], sh.getMaxRows(), 1).setNumberFormat('@');
  }
  XL_SHEET_CACHE_[key] = sh;
  return sh;
}

function xlRows_(key) {
  var sh = xlSheet_(key), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, XL_SCHEMAS[key].cols.length).getValues();
}

function xlAudit_(actor, action, expertId, imageId, detail, strict) {
  try {
    var sh = xlSheet_('audit');
    sh.getRange(sh.getLastRow() + 1, 1, 1, 6).setValues([[xlNow_(), actor || '', action || '', expertId || '', imageId || '', String(detail || '').slice(0, 500)]]);
  } catch (err) {
    if (strict) throw xlErr_('AUDIT_FAILED', 'บันทึกประวัติการทำงานไม่สำเร็จ ยกเลิกรายการนี้');
    try { Logger.log('XL audit failed: ' + err); } catch (ignore) {}
  }
}

function xlValidImageId_(v) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(v)) throw xlErr_('BAD_INPUT', 'รหัสภาพไม่ถูกต้อง');
  return v;
}

// ----- ภาพ -----
function xlImages_() {
  var rows = xlRows_('images'), out = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r[XL_IMG.id]) continue;
    out.push({
      image_id: String(r[XL_IMG.id]), house_id: String(r[XL_IMG.house] || ''), room_type: String(r[XL_IMG.room] || ''),
      view_group: String(r[XL_IMG.group] || ''), lens: String(r[XL_IMG.lens] || ''), image_url: String(r[XL_IMG.url] || ''),
      sha256: String(r[XL_IMG.sha] || ''), width_px: Number(r[XL_IMG.w]) || 0, height_px: Number(r[XL_IMG.h]) || 0,
      active: xlBool_(r[XL_IMG.active]), added_at: String(r[XL_IMG.added] || ''), added_by: String(r[XL_IMG.by] || ''), _row: i + 2
    });
  }
  return out;
}

// ============================ ผู้ใช้ / รหัสผ่าน ===============================
function xlProps_() { return PropertiesService.getScriptProperties(); }

function xlUser_(slot) {
  var raw = xlProps_().getProperty('XL_USER_' + slot);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
function xlSaveUser_(slot, u) { xlProps_().setProperty('XL_USER_' + slot, JSON.stringify(u)); }
function xlGetAcct_(slot) {
  var raw = xlProps_().getProperty('XL_ACC_' + slot);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
function xlEpoch_(slot) { return String(xlProps_().getProperty('XL_EPOCH_' + slot) || '0'); }

function xlNormUsername_(v) {
  if (typeof v !== 'string') return '';
  var s = v.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,29}$/.test(s) ? s : '';
}

function xlFindSlot_(norm) {
  for (var slot in XL_ACCOUNTS) {
    if (!XL_ACCOUNTS.hasOwnProperty(slot)) continue;
    var u = xlUser_(slot);
    if (u && u.username && u.username === norm) return slot;
  }
  return null;
}

function xlSetPassword_(slot, pw) {
  var salt = Utilities.getUuid();
  xlProps_().setProperty('XL_ACC_' + slot, JSON.stringify({ salt: salt, hash: xlSha_(salt + pw) }));
  xlProps_().setProperty('XL_EPOCH_' + slot, String(Number(xlEpoch_(slot)) + 1));   // ยกเลิก token เดิมทั้งหมดของ slot นี้
}

function xlWeak_(pw) {
  if (/^(.)\1+$/.test(pw)) return true;
  var seq = '01234567890123456789', rev = '98765432109876543210';
  if (seq.indexOf(pw) >= 0 || rev.indexOf(pw) >= 0) return true;
  return pw.length < 6;
}

/**
 * ตรวจ username+password พร้อมนับครั้งที่ผิด (5 ครั้ง/15 นาที → ล็อก 15 นาที)
 * นับตาม hash ของ username ที่พิมพ์ ไม่ว่ามีบัญชีจริงหรือไม่ — พฤติกรรมเหมือนกัน ไม่เผยว่า username ไหนมีอยู่
 */
function xlAttempt_(norm, pw) {
  var cache = CacheService.getScriptCache();
  var key = xlSha_('u|' + norm).slice(0, 32);
  return xlWithLock_(function () {
    if (cache.get('lock_' + key)) return { outcome: 'LOCKED' };
    var slot = norm ? xlFindSlot_(norm) : null, ok = false;
    if (slot) {
      var u = xlUser_(slot), rec = xlGetAcct_(slot);
      ok = !!(u && u.active && rec && xlEq_(xlSha_(rec.salt + pw), rec.hash));
    } else {
      xlSha_('x|' + pw);   // ใช้เวลาใกล้เคียงกัน
    }
    if (ok) { cache.remove('fail_' + key); return { outcome: 'OK', slot: slot }; }
    var now = Date.now(), f = null;
    try { f = JSON.parse(cache.get('fail_' + key) || 'null'); } catch (e) { f = null; }
    if (!f || (now - f.t0) > XL_FAIL_WINDOW * 1000) f = { n: 0, t0: now };
    f.n += 1;
    if (f.n >= XL_MAX_FAILS) {
      cache.put('lock_' + key, '1', XL_FAIL_WINDOW);
      cache.remove('fail_' + key);
      xlAudit_(slot || 'UNKNOWN', 'LOGIN_LOCKED', slot || '', '', 'ผิดครบ ' + XL_MAX_FAILS + ' ครั้ง', false);
      return { outcome: 'LOCKED' };
    }
    cache.put('fail_' + key, JSON.stringify(f), XL_FAIL_WINDOW);
    xlAudit_(slot || 'UNKNOWN', 'LOGIN_FAIL', slot || '', '', 'ครั้งที่ ' + f.n, false);
    return { outcome: 'FAIL' };
  });
}

var XL_MSG_INVALID = 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง';
var XL_MSG_LOCKED = 'ใส่รหัสผิดเกินกำหนด ระบบล็อกชั่วคราว 15 นาที';

function xlNewToken_(slot, mustChange) {
  var acct = XL_ACCOUNTS[slot];
  var ttl = acct.role === 'admin' ? XL_TOKEN_TTL_ADMIN : XL_TOKEN_TTL_EXPERT;
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('tok_' + token, JSON.stringify({ id: slot, role: acct.role, ep: xlEpoch_(slot), mc: !!mustChange }), ttl);
  return { token: token, ttl: ttl };
}

function xlLoginPayload_(slot, tk, mustChange) {
  var u = xlUser_(slot) || {};
  return {
    ok: true, token: tk.token, ttl_sec: tk.ttl, must_change: !!mustChange,
    user: { id: slot, label: XL_ACCOUNTS[slot].label, role: XL_ACCOUNTS[slot].role, username: u.username || '' },
    categories: XL_CATEGORIES, category_version: XL_CATEGORY_VERSION, severities: XL_SEVERITIES, evidence_options: XL_EVIDENCE,
    limits: { max_labels: XL_MAX_LABELS, max_note: XL_MAX_NOTE, password_min: XL_PASSWORD_MIN }
  };
}

function xlLogin_(p) {
  var norm = xlNormUsername_(p.username);
  var pw = typeof p.password === 'string' ? p.password : '';
  if (!norm || pw.length === 0 || pw.length > 100) return { ok: false, code: 'INVALID', error: XL_MSG_INVALID };
  var r = xlAttempt_(norm, pw);
  if (r.outcome === 'LOCKED') return { ok: false, code: 'LOCKED', error: XL_MSG_LOCKED };
  if (r.outcome !== 'OK') return { ok: false, code: 'INVALID', error: XL_MSG_INVALID };
  var slot = r.slot, u = xlUser_(slot);
  u.last_login = xlNow_();
  xlSaveUser_(slot, u);
  var tk = xlNewToken_(slot, u.must_change);
  xlAudit_(slot, 'LOGIN_OK', slot, '', '', false);
  return xlLoginPayload_(slot, tk, u.must_change);
}

function xlLogout_(p) {
  var t = typeof p.token === 'string' ? p.token : '';
  if (/^[A-Za-z0-9-]{20,100}$/.test(t)) CacheService.getScriptCache().remove('tok_' + t);
  return { ok: true };
}

/** ตัวตนมาจาก token เท่านั้น */
function xlSession_(p, role, allowMustChange) {
  var t = typeof p.token === 'string' ? p.token : '';
  var expired = xlErr_('AUTH', 'เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่');
  if (!/^[A-Za-z0-9-]{20,100}$/.test(t)) throw expired;
  var cache = CacheService.getScriptCache();
  var raw = cache.get('tok_' + t);
  if (!raw) throw expired;
  var s;
  try { s = JSON.parse(raw); } catch (e) { throw expired; }
  if (!s || !XL_ACCOUNTS.hasOwnProperty(s.id) || xlEpoch_(s.id) !== String(s.ep)) { cache.remove('tok_' + t); throw expired; }
  if (s.mc && !allowMustChange) throw xlErr_('MUST_CHANGE', 'ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน');
  if (role && s.role !== role) throw xlErr_('FORBIDDEN', 'ไม่มีสิทธิ์ใช้งานส่วนนี้');
  return { id: s.id, role: s.role, token: t };
}

function xlChangePassword_(sess, p) {
  var cur = typeof p.current_password === 'string' ? p.current_password : '';
  var nw = typeof p.new_password === 'string' ? p.new_password : '';
  if (nw.length < XL_PASSWORD_MIN || nw.length > 100) throw xlErr_('BAD_INPUT', 'รหัสผ่านใหม่ต้องยาว ' + XL_PASSWORD_MIN + '–100 ตัวอักษร');
  if (nw === cur) throw xlErr_('BAD_INPUT', 'รหัสผ่านใหม่ต้องไม่เหมือนรหัสเดิม');
  var u = xlUser_(sess.id);
  var r = xlAttempt_(u && u.username, cur);
  if (r.outcome === 'LOCKED') throw xlErr_('LOCKED', XL_MSG_LOCKED);
  if (r.outcome !== 'OK' || r.slot !== sess.id) throw xlErr_('REAUTH_FAILED', 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
  xlWithLock_(function () {
    xlSetPassword_(sess.id, nw);
    var uu = xlUser_(sess.id); uu.must_change = false; uu.updated_at = xlNow_(); xlSaveUser_(sess.id, uu);
  });
  CacheService.getScriptCache().remove('tok_' + sess.token);
  xlAudit_(sess.id, 'PASSWORD_CHANGED', sess.id, '', 'เปลี่ยนด้วยตนเอง', false);
  var tk = xlNewToken_(sess.id, false);
  var out = xlLoginPayload_(sess.id, tk, false);
  out.weak = xlWeak_(nw);
  return out;
}

// ======================= ผู้เชี่ยวชาญ: รายการภาพ / อ่านภาพ ======================
/**
 * ลำดับสุ่มคงที่ต่อผู้เชี่ยวชาญ และกระจายมุมของ view_group เดียวกันให้ห่างกัน (ไม่ติดกัน)
 * สมาชิกลำดับที่ j (0..n-1) ของกลุ่มขนาด n ได้ key = (j + u_g) / n — ห่างกันเท่า ๆ กันในช่วง [0,1)
 * ภาพที่ไม่มี view_group ถือเป็นกลุ่มของตัวเอง ไม่ต้องเก็บลำดับไว้ที่ใด คำนวณซ้ำได้ผลเดิมเสมอ
 */
function xlOrder_(expertId, imgs) {
  var groups = {}, i;
  for (i = 0; i < imgs.length; i++) {
    var g = imgs[i].view_group || ('~' + imgs[i].image_id);
    imgs[i]._h = xlSha_('o|' + expertId + '|' + imgs[i].image_id);
    (groups[g] = groups[g] || []).push(imgs[i]);
  }
  for (var gk in groups) {
    if (!groups.hasOwnProperty(gk)) continue;
    var list = groups[gk];
    list.sort(function (a, b) { return a._h < b._h ? -1 : (a._h > b._h ? 1 : 0); });
    var u = parseInt(xlSha_('g|' + expertId + '|' + gk).slice(0, 8), 16) / 4294967296;
    for (var j = 0; j < list.length; j++) list[j]._k = (j + u) / list.length;
  }
  imgs.sort(function (a, b) {
    if (a._k !== b._k) return a._k < b._k ? -1 : 1;
    return a._h < b._h ? -1 : (a._h > b._h ? 1 : 0);
  });
  return imgs;
}

function xlStatusMap_(expertId) {
  var rows = xlRows_('status'), m = {};
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) !== expertId) continue;
    m[String(rows[i][1])] = {
      status: String(rows[i][2] || 'not_started'), no_hazard: xlBool_(rows[i][3]),
      time_spent_sec: Number(rows[i][4]) || 0, submitted_at: String(rows[i][5] || ''), _row: i + 2
    };
  }
  return m;
}

function xlListImages_(sess) {
  var imgs = xlImages_(), act = [], i;
  for (i = 0; i < imgs.length; i++) if (imgs[i].active) act.push(imgs[i]);
  var st = xlStatusMap_(sess.id), rows = xlRows_('labels'), cnt = {};
  var seen = {};
  for (var j = 0; j < rows.length; j++) {
    if (String(rows[j][2]) !== sess.id) continue;               // นับเฉพาะของตัวเอง
    var lk = String(rows[j][0]);
    if (seen[lk]) continue; seen[lk] = true;
    var k = String(rows[j][1]); cnt[k] = (cnt[k] || 0) + 1;
  }
  xlOrder_(sess.id, act);
  var out = [], submitted = 0, draft = 0;
  for (var n = 0; n < act.length; n++) {
    var s = st[act[n].image_id], status = s ? s.status : 'not_started';
    if (status === 'submitted') submitted++; else if (status === 'draft') draft++;
    out.push({ seq: n + 1, image_id: act[n].image_id, status: status, label_count: cnt[act[n].image_id] || 0, no_hazard: s ? s.no_hazard : false });
  }
  return { ok: true, images: out, progress: { total: out.length, submitted: submitted, draft: draft, not_started: out.length - submitted - draft } };
}

function xlGetImage_(sess, p) {
  var imageId = xlValidImageId_(p.image_id), img = null, imgs = xlImages_(), i;
  for (i = 0; i < imgs.length; i++) if (imgs[i].image_id === imageId && imgs[i].active) { img = imgs[i]; break; }
  if (!img) throw xlErr_('NOT_FOUND', 'ไม่พบภาพนี้หรือภาพถูกซ่อน');
  var st = xlStatusMap_(sess.id)[imageId];
  var rows = xlRows_('labels'), byId = {}, order = [], prefix = sess.id + '-';
  for (var j = 0; j < rows.length; j++) {
    var r = rows[j];
    if (String(r[2]) !== sess.id || String(r[1]) !== imageId) continue;   // เฉพาะแถวของตัวเอง
    var sid = String(r[0]);
    if (!byId[sid]) order.push(sid);
    byId[sid] = {
      label_id: sid.indexOf(prefix) === 0 ? sid.slice(prefix.length) : sid,
      x: Number(r[3]), y: Number(r[4]), width: Number(r[5]), height: Number(r[6]),
      category: String(r[7]), severity: Number(r[8]),
      thai_specific: xlBool_(r[9]), not_determinable: xlBool_(r[10]), note: String(r[11] || ''),
      whole_image: xlBool_(r[14]), evidence: String(r[15] || 'visible')
    };
  }
  var mine = order.map(function (k) { return byId[k]; });
  // ไม่ส่ง house_id / room_type / view_group / sha256 ให้ผู้เชี่ยวชาญ
  return { ok: true, image_id: imageId, image_url: img.image_url, status: st ? st.status : 'not_started',
           no_hazard: st ? st.no_hazard : false, submitted_at: st ? st.submitted_at : '', labels: mine };
}

// ====================== ผู้เชี่ยวชาญ: บันทึกร่าง / ส่งภาพ ======================
function xlNum_(v) {
  if (typeof v !== 'number' || !isFinite(v)) throw xlErr_('BAD_INPUT', 'พิกัดกรอบไม่ถูกต้อง');
  return v;
}
function xlR6_(v) { return Math.round(v * 1e6) / 1e6; }
function xlCategorySet_() {
  var m = {};
  for (var i = 0; i < XL_CATEGORIES.length; i++) m[XL_CATEGORIES[i].code] = XL_CATEGORIES[i].th;
  return m;
}

function xlValidateLabels_(arr) {
  if (arr === undefined || arr === null) arr = [];
  if (!Array.isArray(arr)) throw xlErr_('BAD_INPUT', 'รูปแบบข้อมูลกรอบไม่ถูกต้อง');
  if (arr.length > XL_MAX_LABELS) throw xlErr_('BAD_INPUT', 'จำนวนกรอบเกินกำหนด (สูงสุด ' + XL_MAX_LABELS + ' กรอบต่อภาพ)');
  var cats = xlCategorySet_(), out = [], seen = {}, EPS = 1e-6;
  for (var i = 0; i < arr.length; i++) {
    var L = arr[i], no = i + 1;
    if (!L || typeof L !== 'object') throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ไม่ถูกต้อง');
    var id = typeof L.label_id === 'string' ? L.label_id : '';
    if (!/^[A-Za-z0-9_]{6,40}$/.test(id)) throw xlErr_('BAD_INPUT', 'รหัสกรอบที่ ' + no + ' ไม่ถูกต้อง');
    if (seen[id]) throw xlErr_('BAD_INPUT', 'รหัสกรอบซ้ำกัน');
    seen[id] = true;

    if (typeof L.whole_image !== 'boolean') throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ค่า "ทั้งภาพ" ไม่ถูกต้อง');
    var x, y, w, h;
    if (L.whole_image) {                                    // อันตรายที่ไม่มีตำแหน่งชัด: บันทึกเป็น 0,0,1,1
      x = 0; y = 0; w = 1; h = 1;
    } else {
      x = xlNum_(L.x); y = xlNum_(L.y); w = xlNum_(L.width); h = xlNum_(L.height);
      if (x < -EPS || y < -EPS || x > 1 + EPS || y > 1 + EPS || w > 1 + EPS || h > 1 + EPS) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' อยู่นอกภาพ');
      x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y));
      if (x + w > 1) w = 1 - x;
      if (y + h > 1) h = 1 - y;
      if (w < XL_MIN_BOX || h < XL_MIN_BOX) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' เล็กเกินไป');
    }
    var cat = typeof L.category === 'string' ? L.category : '';
    if (!cats.hasOwnProperty(cat)) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ยังไม่ได้เลือกหมวดที่ถูกต้อง');
    var sev = L.severity;
    if (sev !== 1 && sev !== 2 && sev !== 3) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ยังไม่ได้เลือกระดับความรุนแรง');
    if (typeof L.thai_specific !== 'boolean' || typeof L.not_determinable !== 'boolean') throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ข้อมูลช่องเลือกไม่ถูกต้อง');
    if (XL_EVIDENCE.indexOf(L.evidence) < 0) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ' ยังไม่ได้ระบุว่าเห็นตรงๆ หรืออนุมาน');
    var note = L.note === undefined || L.note === null ? '' : L.note;
    if (typeof note !== 'string') throw xlErr_('BAD_INPUT', 'หมายเหตุไม่ถูกต้อง');
    note = note.trim();
    if (note.length > XL_MAX_NOTE) throw xlErr_('BAD_INPUT', 'หมายเหตุยาวเกิน ' + XL_MAX_NOTE + ' ตัวอักษร');
    if (cat === XL_OTHER_CODE && note.length === 0) throw xlErr_('BAD_INPUT', 'กรอบที่ ' + no + ': หมวด "อื่นๆ" ต้องระบุหมายเหตุ');

    out.push({ label_id: id, x: xlR6_(x), y: xlR6_(y), width: xlR6_(w), height: xlR6_(h), category: cat, severity: sev,
               thai_specific: L.thai_specific, not_determinable: L.not_determinable, note: note,
               whole_image: L.whole_image, evidence: L.evidence });
  }
  return out;
}

function xlSave_(sess, p, submit) {
  var imageId = xlValidImageId_(p.image_id);
  var labels = xlValidateLabels_(p.labels);
  if (p.no_hazard !== undefined && typeof p.no_hazard !== 'boolean') throw xlErr_('BAD_INPUT', 'ค่า "ไม่พบจุดเสี่ยง" ไม่ถูกต้อง');
  var noHazard = p.no_hazard === true;
  if (noHazard && labels.length > 0) throw xlErr_('CONFLICT', 'เลือก "ไม่พบจุดเสี่ยง" ไม่ได้ เมื่อมีกรอบอยู่ในภาพ');
  if (submit && !noHazard && labels.length === 0) throw xlErr_('EMPTY', 'ยังไม่มีกรอบ — หากไม่พบจุดเสี่ยงให้กด "ไม่พบจุดเสี่ยง" ก่อนส่ง');
  var delta = 0;
  if (p.time_delta_sec !== undefined && p.time_delta_sec !== null) {
    if (typeof p.time_delta_sec !== 'number' || !isFinite(p.time_delta_sec)) throw xlErr_('BAD_INPUT', 'ค่าเวลาไม่ถูกต้อง');
    delta = Math.max(0, Math.min(XL_MAX_DELTA_SEC, Math.round(p.time_delta_sec)));
  }
  var expId = sess.id;

  return xlWithLock_(function () {
    var img = null, imgs = xlImages_(), i;
    for (i = 0; i < imgs.length; i++) if (imgs[i].image_id === imageId && imgs[i].active) { img = imgs[i]; break; }
    if (!img) throw xlErr_('NOT_FOUND', 'ไม่พบภาพนี้หรือภาพถูกซ่อน');
    var st = xlStatusMap_(expId)[imageId];
    if (st && st.status === 'submitted') throw xlErr_('LOCKED_SUBMITTED', 'ภาพนี้ส่งแล้ว แก้ไขไม่ได้ (หากต้องแก้ไข ให้ติดต่อผู้ดูแลเพื่อปลดล็อก)');

    // ----- กรอบ: เพิ่มชุดใหม่ต่อท้าย แล้วลบแถวเดิมของ "ผู้ใช้นี้ + ภาพนี้" (ไม่เขียนทั้งชีตใหม่) -----
    var sh = xlSheet_('labels'), nCols = XL_SCHEMAS.labels.cols.length, last = sh.getLastRow();
    var oldRows = [], created = {};
    if (last >= 2) {
      var idCols = sh.getRange(2, 1, last - 1, 3).getValues();           // label_id, image_id, expert_id
      var createdCol = sh.getRange(2, 13, last - 1, 1).getValues();
      for (var r = 0; r < idCols.length; r++) {
        if (String(idCols[r][2]) === expId && String(idCols[r][1]) === imageId) {
          oldRows.push(r + 2);
          created[String(idCols[r][0])] = String(createdCol[r][0] || '');
        }
      }
    }
    var now = xlNow_(), mine = [];
    for (var k = 0; k < labels.length; k++) {
      var L = labels[k], sid = expId + '-' + L.label_id;
      mine.push([sid, imageId, expId, L.x, L.y, L.width, L.height, L.category, L.severity, L.thai_specific, L.not_determinable,
                 L.note, created[sid] || now, now, L.whole_image, L.evidence]);
    }
    if (mine.length) sh.getRange(last + 1, 1, mine.length, nCols).setValues(mine);   // เพิ่มก่อน…
    for (var d = oldRows.length - 1; d >= 0; d--) sh.deleteRow(oldRows[d]);            // …แล้วลบของเดิมจากล่างขึ้นบน

    // ----- สถานะ -----
    var status = submit ? 'submitted' : ((labels.length > 0 || noHazard) ? 'draft' : 'not_started');
    var row = [expId, imageId, status, noHazard, (st ? st.time_spent_sec : 0) + delta, submit ? now : ''];
    var ssh = xlSheet_('status');
    if (st) ssh.getRange(st._row, 1, 1, 6).setValues([row]);
    else ssh.getRange(ssh.getLastRow() + 1, 1, 1, 6).setValues([row]);

    if (submit) xlAudit_(expId, 'SUBMIT', expId, imageId, 'labels=' + labels.length + (noHazard ? ' no_hazard' : ''), false);
    return { ok: true, status: status, label_count: labels.length, saved_at: now, submitted_at: submit ? now : '' };
  });
}

// ============================== ผู้ดูแลระบบ ==================================
function xlExpertSlots_() {
  var ids = [];
  for (var id in XL_ACCOUNTS) if (XL_ACCOUNTS.hasOwnProperty(id) && XL_ACCOUNTS[id].role === 'expert') ids.push(id);
  return ids;
}

function xlSlotHasData_(slot) {
  var s = xlRows_('status'), l = xlRows_('labels'), i;
  for (i = 0; i < s.length; i++) if (String(s[i][0]) === slot) return true;
  for (i = 0; i < l.length; i++) if (String(l[i][2]) === slot) return true;
  return false;
}

function xlAdminUsers_() {
  var slots = xlExpertSlots_(), srows = xlRows_('status'), imgs = xlImages_(), act = {}, total = 0, i;
  for (i = 0; i < imgs.length; i++) if (imgs[i].active) { act[imgs[i].image_id] = true; total++; }
  var out = [];
  for (var n = 0; n < slots.length; n++) {
    var slot = slots[n], u = xlUser_(slot) || {}, sub = 0, dr = 0;
    for (i = 0; i < srows.length; i++) {
      if (String(srows[i][0]) !== slot || !act[String(srows[i][1])]) continue;
      if (String(srows[i][2]) === 'submitted') sub++; else if (String(srows[i][2]) === 'draft') dr++;
    }
    out.push({ slot: slot, label: XL_ACCOUNTS[slot].label, username: u.username || '', configured: !!(u.username && xlGetAcct_(slot)),
               active: !!u.active, must_change: !!u.must_change, last_login: u.last_login || '',
               submitted: sub, draft: dr, total: total, has_data: xlSlotHasData_(slot) });
  }
  var a = xlUser_('ADMIN') || {};
  return { ok: true, users: out, admin: { username: a.username || XL_ADMIN_USERNAME, last_login: a.last_login || '' } };
}

function xlAdminSetUser_(adm, p) {
  var slot = typeof p.slot === 'string' ? p.slot : '';
  if (!XL_ACCOUNTS.hasOwnProperty(slot) || XL_ACCOUNTS[slot].role !== 'expert') throw xlErr_('BAD_INPUT', 'ช่องผู้ใช้ไม่ถูกต้อง');
  var norm = xlNormUsername_(p.username);
  if (!norm) throw xlErr_('BAD_INPUT', 'username ต้องยาว 3–30 ตัว ใช้ a–z 0–9 . _ - เท่านั้น และขึ้นต้นด้วยตัวอักษรหรือตัวเลข');
  var pw = typeof p.password === 'string' ? p.password : '';
  if (pw.length < XL_PASSWORD_MIN || pw.length > 100) throw xlErr_('BAD_INPUT', 'รหัสผ่านต้องยาว ' + XL_PASSWORD_MIN + '–100 ตัวอักษร');
  if (p.must_change !== undefined && typeof p.must_change !== 'boolean') throw xlErr_('BAD_INPUT', 'ค่า must_change ไม่ถูกต้อง');

  // ยืนยันตัวตนผู้ดูแลอีกครั้ง (ผิดนับรวมกับตัวนับล็อกอินของผู้ดูแล)
  var adminU = xlUser_('ADMIN'), apw = typeof p.admin_password === 'string' ? p.admin_password : '';
  var re = xlAttempt_(adminU && adminU.username, apw);
  if (re.outcome === 'LOCKED') throw xlErr_('LOCKED', XL_MSG_LOCKED);
  if (re.outcome !== 'OK' || re.slot !== 'ADMIN') throw xlErr_('REAUTH_FAILED', 'รหัสผ่านผู้ดูแลที่ยืนยันไม่ถูกต้อง');

  return xlWithLock_(function () {
    var other = xlFindSlot_(norm);
    if (other && other !== slot) throw xlErr_('USERNAME_TAKEN', 'username นี้ถูกใช้แล้ว');
    var existing = xlUser_(slot), renamed = !!(existing && existing.username && existing.username !== norm);
    if (renamed && xlSlotHasData_(slot) && p.same_person !== true) {
      throw xlErr_('SLOT_IN_USE', 'ช่องนี้มีข้อมูล label แล้ว การเปลี่ยน username จะทำให้ข้อมูลของคนสองคนปนกัน — หากเป็นคนเดิมให้ยืนยัน หากเป็นคนใหม่ให้ปิดช่องนี้และใช้ช่องอื่น');
    }
    var now = xlNow_();
    var u = { username: norm, active: true, must_change: p.must_change === true,
              created_at: existing && existing.created_at ? existing.created_at : now, updated_at: now,
              last_login: existing && existing.last_login ? existing.last_login : '' };
    xlSaveUser_(slot, u);
    xlSetPassword_(slot, pw);
    xlAudit_(adm.id, existing && existing.username ? 'USER_UPDATED' : 'USER_CREATED', slot, '', (renamed ? 'username เปลี่ยน; ' : '') + (u.must_change ? 'ต้องเปลี่ยนรหัสครั้งแรก' : ''), false);
    return { ok: true, slot: slot, username: norm, weak: xlWeak_(pw) };
  });
}

function xlAdminSetUserActive_(adm, p) {
  var slot = typeof p.slot === 'string' ? p.slot : '';
  if (!XL_ACCOUNTS.hasOwnProperty(slot) || XL_ACCOUNTS[slot].role !== 'expert') throw xlErr_('BAD_INPUT', 'ช่องผู้ใช้ไม่ถูกต้อง');
  if (typeof p.active !== 'boolean') throw xlErr_('BAD_INPUT', 'ค่า active ไม่ถูกต้อง');
  if (p.active) {                                            // เปิดกลับต้องยืนยันรหัสผู้ดูแล; ปิดทำได้ทันที
    var adminU = xlUser_('ADMIN'), re = xlAttempt_(adminU && adminU.username, typeof p.admin_password === 'string' ? p.admin_password : '');
    if (re.outcome === 'LOCKED') throw xlErr_('LOCKED', XL_MSG_LOCKED);
    if (re.outcome !== 'OK' || re.slot !== 'ADMIN') throw xlErr_('REAUTH_FAILED', 'รหัสผ่านผู้ดูแลที่ยืนยันไม่ถูกต้อง');
  }
  return xlWithLock_(function () {
    var u = xlUser_(slot);
    if (!u || !u.username) throw xlErr_('NOT_FOUND', 'ช่องนี้ยังไม่ได้ตั้งค่าผู้ใช้');
    u.active = p.active; u.updated_at = xlNow_(); xlSaveUser_(slot, u);
    xlProps_().setProperty('XL_EPOCH_' + slot, String(Number(xlEpoch_(slot)) + 1));   // ยกเลิก token เดิม
    xlAudit_(adm.id, p.active ? 'USER_ENABLED' : 'USER_DISABLED', slot, '', '', false);
    return { ok: true, slot: slot, active: p.active };
  });
}

function xlAdminListImages_() {
  var imgs = xlImages_(), out = [];
  for (var i = 0; i < imgs.length; i++) {
    var m = imgs[i];
    out.push({ image_id: m.image_id, house_id: m.house_id, room_type: m.room_type, view_group: m.view_group, lens: m.lens,
               image_url: m.image_url, sha256: m.sha256, width_px: m.width_px, height_px: m.height_px, active: m.active, added_at: m.added_at });
  }
  return { ok: true, images: out };
}

function xlAdminProgress_() {
  var imgs = xlImages_(), act = {}, actList = [], i, e;
  for (i = 0; i < imgs.length; i++) if (imgs[i].active) { act[imgs[i].image_id] = true; actList.push(imgs[i]); }
  var experts = xlExpertSlots_(), per = {}, cell = {};
  for (e = 0; e < experts.length; e++) per[experts[e]] = { submitted: 0, draft: 0, label_count: 0, time_spent_sec: 0 };
  var srows = xlRows_('status');
  for (i = 0; i < srows.length; i++) {
    var eid = String(srows[i][0]), iid = String(srows[i][1]);
    if (!per[eid] || !act[iid]) continue;
    var stt = String(srows[i][2]);
    cell[iid + '|' + eid] = { status: stt, no_hazard: xlBool_(srows[i][3]), label_count: 0 };
    if (stt === 'submitted') per[eid].submitted++; else if (stt === 'draft') per[eid].draft++;
    per[eid].time_spent_sec += Number(srows[i][4]) || 0;
  }
  var lrows = xlRows_('labels'), seen = {};
  for (i = 0; i < lrows.length; i++) {
    var le = String(lrows[i][2]), li = String(lrows[i][1]), lk = String(lrows[i][0]);
    if (seen[lk] || !per[le] || !act[li]) continue; seen[lk] = true;
    per[le].label_count++;
    var c = cell[li + '|' + le]; if (c) c.label_count++;
  }
  var list = [];
  for (e = 0; e < experts.length; e++) {
    var p = per[experts[e]], u = xlUser_(experts[e]) || {};
    list.push({ expert_id: experts[e], label: XL_ACCOUNTS[experts[e]].label, configured: !!u.username, total: actList.length,
                submitted: p.submitted, draft: p.draft, not_started: actList.length - p.submitted - p.draft,
                label_count: p.label_count, time_spent_sec: p.time_spent_sec });
  }
  var mx = [];
  for (i = 0; i < actList.length; i++) {
    var row = { image_id: actList[i].image_id, house_id: actList[i].house_id, view_group: actList[i].view_group, lens: actList[i].lens, by_expert: {} };
    for (e = 0; e < experts.length; e++) {
      row.by_expert[experts[e]] = cell[actList[i].image_id + '|' + experts[e]] || { status: 'not_started', no_hazard: false, label_count: 0 };
    }
    mx.push(row);
  }
  return { ok: true, total_images: actList.length, experts: list, matrix: mx };
}

function xlAdminSetActive_(adm, p) {
  var imageId = xlValidImageId_(p.image_id);
  if (typeof p.active !== 'boolean') throw xlErr_('BAD_INPUT', 'ค่า active ไม่ถูกต้อง');
  return xlWithLock_(function () {
    var imgs = xlImages_(), hit = null;
    for (var i = 0; i < imgs.length; i++) if (imgs[i].image_id === imageId) { hit = imgs[i]; break; }
    if (!hit) throw xlErr_('NOT_FOUND', 'ไม่พบภาพนี้');
    xlSheet_('images').getRange(hit._row, XL_IMG.active + 1).setValue(p.active);
    xlAudit_(adm.id, p.active ? 'IMAGE_ENABLED' : 'IMAGE_HIDDEN', '', imageId, '', false);
    return { ok: true, image_id: imageId, active: p.active };
  });
}

// ----- นำเข้าภาพ -----
function xlImageFolder_() {
  var ssFile = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId());
  var parents = ssFile.getParents();
  var parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  var it = parent.getFoldersByName(XL_IMAGE_FOLDER);
  return it.hasNext() ? it.next() : parent.createFolder(XL_IMAGE_FOLDER);
}

/** อ่านขนาดและตรวจ EXIF จาก JPEG (bytes เป็น signed ตามที่ Apps Script ให้) — คืน null ถ้าไม่ใช่ JPEG ที่อ่านได้ */
function xlJpegInfo_(bytes) {
  var n = bytes.length, i = 2, info = { width: 0, height: 0, exif: false };
  if (n < 4 || bytes[0] !== -1 || bytes[1] !== -40) return null;
  while (i + 3 < n) {
    if (bytes[i] !== -1) { i++; continue; }
    var m = bytes[i + 1] & 255;
    if (m === 0xFF) { i++; continue; }
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    if (m === 0xD9 || m === 0xDA) break;
    var len = ((bytes[i + 2] & 255) << 8) | (bytes[i + 3] & 255);
    if (len < 2) return null;
    if (m === 0xE1 && bytes[i + 4] === 69 && bytes[i + 5] === 120 && bytes[i + 6] === 105 && bytes[i + 7] === 102) info.exif = true;   // "Exif"
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC && !info.width) {
      info.height = ((bytes[i + 5] & 255) << 8) | (bytes[i + 6] & 255);
      info.width = ((bytes[i + 7] & 255) << 8) | (bytes[i + 8] & 255);
    }
    i += 2 + len;
  }
  return info.width ? info : null;
}

function xlValidMeta_(p) {
  var group = p.view_group === undefined || p.view_group === null ? '' : p.view_group;
  if (typeof group !== 'string' || (group !== '' && !/^[A-Za-z0-9_-]{1,40}$/.test(group))) throw xlErr_('BAD_INPUT', 'view_group ไม่ถูกต้อง');
  var lens = p.lens === undefined || p.lens === null ? '' : p.lens;
  if (lens !== '' && lens !== '1x' && lens !== '0.5x') throw xlErr_('BAD_INPUT', 'lens ต้องเป็น 1x หรือ 0.5x');
  var room = p.room_type === undefined || p.room_type === null ? '' : p.room_type;
  if (typeof room !== 'string' || room.length > 40) throw xlErr_('BAD_INPUT', 'room_type ไม่ถูกต้อง');
  return { view_group: group, lens: lens, room_type: room.trim() };
}

/** แกนกลางการลงทะเบียนภาพ ใช้ทั้งจากหน้าเว็บและจาก registerImagesFromFolder() — คืน { image_id, url, warnings } */
function xlRegisterImage_(actor, imageId, bytes, sha256Claimed, meta, allowNonstandard) {
  if (!/^H\d{2}_P\d{2,3}$/.test(imageId)) throw xlErr_('BAD_INPUT', 'ชื่อภาพต้องเป็นรูปแบบ H03_P02 (ห้ามมีชื่อห้อง)');
  var info = xlJpegInfo_(bytes);
  if (!info) throw xlErr_('BAD_IMAGE', 'ไฟล์ต้องเป็น JPEG ที่อ่านได้');
  if (info.exif) throw xlErr_('HAS_EXIF', 'ภาพยังมี EXIF/GPS — ใช้ภาพที่แอป AI ประมวลผลแล้ว (runs/.../images/) ไม่ใช่ไฟล์ต้นฉบับ');
  var longEdge = Math.max(info.width, info.height), warnings = [];
  if (longEdge > XL_IMG_LONG_EDGE_MAX || longEdge < XL_IMG_LONG_EDGE_MIN) {
    if (!allowNonstandard) throw xlErr_('BAD_SIZE', 'ด้านยาวของภาพคือ ' + longEdge + ' px (มาตรฐาน ' + XL_IMG_LONG_EDGE_MIN + '–' + XL_IMG_LONG_EDGE_MAX + ') — ยืนยันหากตั้งใจ');
    warnings.push('size_nonstandard');
  }
  var sha = xlShaBytes_(bytes);
  if (typeof sha256Claimed === 'string' && sha256Claimed.toLowerCase() !== sha) throw xlErr_('SHA_MISMATCH', 'ไฟล์ที่ส่งมาไม่ตรงกับค่า sha256 ที่คำนวณจากเครื่องคุณ (ไฟล์เสียหายระหว่างส่ง)');
  var folder = xlImageFolder_();
  return xlWithLock_(function () {
    var imgs = xlImages_(), i;
    for (i = 0; i < imgs.length; i++) {
      if (imgs[i].image_id === imageId) throw xlErr_('DUPLICATE_ID', 'มีภาพรหัส ' + imageId + ' อยู่แล้ว');
      if (imgs[i].sha256 === sha) throw xlErr_('DUPLICATE_CONTENT', 'ไฟล์นี้ซ้ำกับภาพ ' + imgs[i].image_id);
    }
    var file = folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', imageId + '.jpg'));
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
    var url = 'https://drive.google.com/uc?id=' + file.getId();
    var sh = xlSheet_('images');
    sh.getRange(sh.getLastRow() + 1, 1, 1, XL_SCHEMAS.images.cols.length).setValues([[
      imageId, imageId.slice(0, 3), meta.room_type, meta.view_group, meta.lens, url, sha, info.width, info.height, true, xlNow_(), actor]]);
    xlAudit_(actor, 'IMAGE_ADDED', '', imageId, info.width + 'x' + info.height, false);
    return { image_id: imageId, image_url: url, sha256: sha, width_px: info.width, height_px: info.height, warnings: warnings };
  });
}

function xlAdminAddImage_(adm, p) {
  var imageId = typeof p.image_id === 'string' ? p.image_id : '';
  if (p.mime_type !== 'image/jpeg') throw xlErr_('BAD_INPUT', 'รองรับเฉพาะ JPEG');
  if (typeof p.image_base64 !== 'string' || p.image_base64.length === 0) throw xlErr_('BAD_INPUT', 'ต้องแนบไฟล์ภาพ');
  var b64 = p.image_base64.indexOf(',') >= 0 ? p.image_base64.split(',')[1] : p.image_base64;
  if (!b64 || b64.length > XL_MAX_IMAGE_B64) throw xlErr_('BAD_INPUT', 'ไฟล์ภาพว่างหรือใหญ่เกินไป');
  if (typeof p.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(p.sha256)) throw xlErr_('BAD_INPUT', 'ต้องแนบ sha256 ของไฟล์');
  var meta = xlValidMeta_(p);
  var res = xlRegisterImage_(adm.id, imageId, Utilities.base64Decode(b64), p.sha256, meta, p.allow_nonstandard === true);
  res.ok = true;
  return res;
}

function xlAdminBulkMeta_(adm, p) {
  if (!Array.isArray(p.rows) || p.rows.length === 0 || p.rows.length > 600) throw xlErr_('BAD_INPUT', 'rows ต้องเป็นรายการ 1–600 แถว');
  var clean = [], i;
  for (i = 0; i < p.rows.length; i++) {
    var r = p.rows[i];
    if (!r || typeof r !== 'object') throw xlErr_('BAD_INPUT', 'แถวที่ ' + (i + 1) + ' ไม่ถูกต้อง');
    clean.push({ image_id: xlValidImageId_(r.image_id), meta: xlValidMeta_(r) });
  }
  return xlWithLock_(function () {
    var sh = xlSheet_('images'), last = sh.getLastRow();
    if (last < 2) throw xlErr_('NOT_FOUND', 'ยังไม่มีภาพ');
    var block = sh.getRange(2, XL_IMG.room + 1, last - 1, 3).getValues();     // room_type, view_group, lens
    var ids = sh.getRange(2, 1, last - 1, 1).getValues(), pos = {}, notFound = [];
    for (i = 0; i < ids.length; i++) pos[String(ids[i][0])] = i;
    var updated = 0;
    for (i = 0; i < clean.length; i++) {
      var at = pos[clean[i].image_id];
      if (at === undefined) { notFound.push(clean[i].image_id); continue; }
      block[at] = [clean[i].meta.room_type, clean[i].meta.view_group, clean[i].meta.lens];
      updated++;
    }
    sh.getRange(2, XL_IMG.room + 1, last - 1, 3).setValues(block);
    xlAudit_(adm.id, 'IMAGE_META_BULK', '', '', 'updated=' + updated + ' not_found=' + notFound.length, false);
    return { ok: true, updated: updated, not_found: notFound };
  });
}

function xlAdminUnlock_(adm, p) {
  var expId = typeof p.target_expert_id === 'string' ? p.target_expert_id : '';
  if (!XL_ACCOUNTS.hasOwnProperty(expId) || XL_ACCOUNTS[expId].role !== 'expert') throw xlErr_('BAD_INPUT', 'ผู้เชี่ยวชาญไม่ถูกต้อง');
  var imageId = xlValidImageId_(p.image_id);
  var reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  if (reason.length < 3) throw xlErr_('BAD_INPUT', 'ต้องระบุเหตุผลในการปลดล็อก (อย่างน้อย 3 ตัวอักษร)');
  return xlWithLock_(function () {
    var st = xlStatusMap_(expId)[imageId];
    if (!st || st.status !== 'submitted') throw xlErr_('NOT_SUBMITTED', 'ภาพนี้ยังไม่ได้ถูกส่ง จึงไม่ต้องปลดล็อก');
    xlAudit_(adm.id, 'UNLOCK', expId, imageId, reason, true);        // บันทึกก่อน ถ้าล้มเหลวจะไม่ปลดล็อก
    xlSheet_('status').getRange(st._row, 1, 1, 6).setValues([[expId, imageId, 'draft', st.no_hazard, st.time_spent_sec, '']]);
    return { ok: true, expert_id: expId, image_id: imageId, status: 'draft' };
  });
}

// ------------------------------ Export CSV ----------------------------------
function xlCsvCell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) v = "'" + v;
  var s = String(v);
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function xlCsv_(header, rows) {
  var lines = [header.map(xlCsvCell_).join(',')];
  for (var i = 0; i < rows.length; i++) lines.push(rows[i].map(xlCsvCell_).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** ลำดับคอลัมน์ ExpertLabels.csv ตรงกับ ai_labels.csv ของแอป AI (+ whole_image, updated_at, category_label_th ต่อท้าย) */
var XL_EXPORT_LABEL_COLS = ['label_id', 'image_id', 'expert_id', 'x', 'y', 'width', 'height', 'category', 'severity', 'thai_specific',
  'not_determinable', 'note', 'evidence', 'confidence', 'valid', 'problems', 'created_at', 'whole_image', 'updated_at', 'category_label_th'];

function xlAdminExport_(adm) {
  var cats = xlCategorySet_(), lrows = xlRows_('labels'), L = [], seen = {}, i;
  for (i = 0; i < lrows.length; i++) {
    var r = lrows[i];
    if (!r[0] || seen[String(r[0])]) continue; seen[String(r[0])] = true;
    L.push([String(r[0]), String(r[1]), String(r[2]), Number(r[3]), Number(r[4]), Number(r[5]), Number(r[6]), String(r[7]), Number(r[8]),
            xlBool_(r[9]), xlBool_(r[10]), String(r[11] || ''), String(r[15] || ''), '', '', '', String(r[12] || ''),
            xlBool_(r[14]), String(r[13] || ''), cats[String(r[7])] || '']);
  }
  var srows = xlRows_('status'), S = [];
  for (i = 0; i < srows.length; i++) {
    if (!srows[i][0]) continue;
    S.push([String(srows[i][0]), String(srows[i][1]), String(srows[i][2]), xlBool_(srows[i][3]), Number(srows[i][4]) || 0, String(srows[i][5] || '')]);
  }
  var imgs = xlImages_();
  var I = imgs.map(function (x) { return [x.image_id, x.house_id, x.room_type, x.view_group, x.lens, x.image_url, x.sha256, x.width_px, x.height_px, x.active, x.added_at, x.added_by]; });
  var A = xlRows_('audit').map(function (x) { return x.map(function (c) { return String(c === null || c === undefined ? '' : c); }); });
  xlAudit_(adm.id, 'EXPORT', '', '', 'labels=' + L.length + ' status=' + S.length, false);
  return { ok: true, generated_at: xlNow_(), files: {
    'ExpertLabels.csv': xlCsv_(XL_EXPORT_LABEL_COLS, L),
    'ExpertImageStatus.csv': xlCsv_(XL_SCHEMAS.status.cols, S),
    'LabelImages.csv': xlCsv_(XL_SCHEMAS.images.cols, I),
    'ExpertAuditLog.csv': xlCsv_(XL_SCHEMAS.audit.cols, A)
  } };
}

// ========================= ฟังก์ชันสำหรับรันใน Editor ========================
/**
 * รัน "ครั้งเดียว" จาก Editor: สร้างชีต + บัญชีผู้ดูแล (username = admin) พร้อมรหัสผ่านชั่วคราว
 * ระบบบังคับให้เปลี่ยนรหัสผ่านเมื่อเข้าครั้งแรก  ผู้เชี่ยวชาญตั้งผ่านหน้าเว็บของผู้ดูแล (ไม่มีรหัสของอาจารย์ในไฟล์นี้)
 * ใส่รหัสชั่วคราวของคุณเองในบล็อกด้านล่าง → รัน → "ลบบล็อกนั้นทิ้ง" → บันทึกไฟล์
 * ห้าม commit ไฟล์ที่ยังมีบล็อกรหัสชั่วคราวขึ้น GitHub
 */
function setupExpertAccounts() {
  var tempAdminPassword = '';
  // ===== START TEMP PASSWORD (ลบบล็อกนี้ทิ้งหลังรันสำเร็จ) =====
  tempAdminPassword = 'ใส่รหัสชั่วคราวของคุณที่นี่';
  // ===== END TEMP PASSWORD =====

  XL_SHEET_CACHE_ = {};
  xlSheet_('images'); xlSheet_('labels'); xlSheet_('status'); xlSheet_('audit');

  var now = xlNow_();
  for (var slot in XL_ACCOUNTS) {
    if (XL_ACCOUNTS.hasOwnProperty(slot) && slot !== 'ADMIN' && !xlUser_(slot)) {
      xlSaveUser_(slot, { username: '', active: false, must_change: false, created_at: now, updated_at: now, last_login: '' });
    }
  }
  if (xlGetAcct_('ADMIN') && xlUser_('ADMIN')) {
    Logger.log('มีบัญชีผู้ดูแลอยู่แล้ว ไม่เปลี่ยนรหัส (หากลืมรหัส ใช้ resetExpertPassword)');
    return;
  }
  if (typeof tempAdminPassword !== 'string' || tempAdminPassword.length < 8 || tempAdminPassword === 'ใส่รหัสชั่วคราวของคุณที่นี่') {
    throw new Error('ใส่รหัสผ่านชั่วคราวของผู้ดูแล (อย่างน้อย 8 ตัวอักษร) ในบล็อก TEMP PASSWORD ก่อนรัน');
  }
  xlSaveUser_('ADMIN', { username: XL_ADMIN_USERNAME, active: true, must_change: true, created_at: now, updated_at: now, last_login: '' });
  xlSetPassword_('ADMIN', tempAdminPassword);
  xlAudit_('EDITOR', 'SETUP', 'ADMIN', '', 'สร้างบัญชีผู้ดูแล (ต้องเปลี่ยนรหัสครั้งแรก)', false);
  Logger.log('สร้างชีตและบัญชีผู้ดูแลแล้ว username = ' + XL_ADMIN_USERNAME + ' — เข้าสู่ระบบด้วยรหัสชั่วคราว แล้วระบบจะให้ตั้งรหัสใหม่; อย่าลืมลบบล็อก TEMP PASSWORD');
}

/**
 * กู้รหัสผ่าน (เช่นผู้ดูแลลืมรหัส) — slot = 'ADMIN' | 'EXP1' | 'EXP2' | 'EXP3'
 * Editor ส่งพารามิเตอร์ไม่ได้ ให้สร้างฟังก์ชันชั่วคราว: function tmp(){ resetExpertPassword('ADMIN','รหัสชั่วคราว'); }
 * ยกเลิก token เดิม ล้างการล็อก และบังคับเปลี่ยนรหัสเมื่อเข้าครั้งถัดไป (mustChange=false เพื่อยกเว้น)
 */
function resetExpertPassword(slotId, newPassword, mustChange) {
  var slot = String(slotId || '').toUpperCase();
  if (!XL_ACCOUNTS.hasOwnProperty(slot)) throw new Error('ไม่รู้จัก slot ' + slotId);
  if (typeof newPassword !== 'string' || newPassword.length < XL_PASSWORD_MIN || newPassword.length > 100) throw new Error('รหัสผ่านต้องยาว ' + XL_PASSWORD_MIN + '–100 ตัวอักษร');
  XL_SHEET_CACHE_ = {};
  var u = xlUser_(slot);
  if (!u || !u.username) throw new Error('slot ' + slot + ' ยังไม่มี username — ตั้งผ่านหน้าผู้ดูแลก่อน');
  u.must_change = mustChange !== false; u.active = true; u.updated_at = xlNow_();
  xlSaveUser_(slot, u);
  xlSetPassword_(slot, newPassword);
  var cache = CacheService.getScriptCache(), key = xlSha_('u|' + u.username).slice(0, 32);
  cache.remove('fail_' + key); cache.remove('lock_' + key);
  xlAudit_('EDITOR', 'PASSWORD_RESET', slot, '', '', false);
  Logger.log('ตั้งรหัสผ่านใหม่ให้ ' + slot + ' แล้ว และยกเลิกเซสชันเดิม');
}

/**
 * นำเข้าภาพจำนวนมากจากโฟลเดอร์ Drive (ทางเลือกแทนการอัปโหลดทีละภาพในหน้าเว็บ)
 * ไฟล์ต้องเป็นภาพที่แอป AI ประมวลผลแล้ว ชื่อ H03_P02.jpg — ผ่านการตรวจเดียวกับหน้าเว็บ (JPEG, ด้านยาว, ไม่มี EXIF, ไม่ซ้ำ)
 */
function registerImagesFromFolder(folderId) {
  XL_SHEET_CACHE_ = {};
  var files = DriveApp.getFolderById(folderId).getFiles(), ok = 0, problems = [];
  while (files.hasNext()) {
    var f = files.next(), m = /^(H\d{2}_P\d{2,3})\.jpe?g$/i.exec(f.getName());
    if (!m) { problems.push(f.getName() + ': ชื่อไม่ตรงรูปแบบ'); continue; }
    try {
      xlRegisterImage_('EDITOR', m[1].toUpperCase(), f.getBlob().getBytes(), null, { view_group: '', lens: '', room_type: '' }, false);
      ok++;
    } catch (e) { problems.push(f.getName() + ': ' + e.message); }
  }
  Logger.log('นำเข้าสำเร็จ ' + ok + ' ภาพ' + (problems.length ? ' | ข้าม ' + problems.length + ': ' + problems.join(' ; ') : ''));
}
