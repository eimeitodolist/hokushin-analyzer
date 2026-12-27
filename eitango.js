'use strict';

// 英単語アプリ「EIMEI丸 英単語の達人」のランキング用サーバー。
// 預かるのはニックネームとポイントだけ。問題ごとの記録は各生徒の端末に残る。
// DATABASE_URL を設定すると記録はデータベースに残る。未設定でサーバーのデータが消えても、生徒がアプリを開くたびに端末から送り直されて元に戻る。

const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const zlib    = require('zlib');
const express = require('express');

const DATA_DIR  = process.env.EITANGO_DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'eitango.json');
const JOIN_CODE  = process.env.EITANGO_CODE || '';   // 生徒用の合言葉（未設定ならだれでも参加できる）
const ADMIN_CODE = process.env.EITANGO_ADMIN || '';  // 先生用の合言葉（未設定なら削除機能は使えない）

const MAX_USERS = 500;
const MAX_NAME = 10;
const MAX_POINTS = 10000000;
const RATE_LIMIT_PER_MINUTE = 120;

// 保存先：DATABASE_URL があれば PostgreSQL（再起動しても消えない）、なければファイル
const DATABASE_URL = process.env.EITANGO_DATABASE_URL || process.env.DATABASE_URL || '';
const useFile = !DATABASE_URL;

let db = { users: {}, removed: [] };
const adopt = loaded => {
  if (loaded && loaded.users) db = { users: loaded.users, removed: loaded.removed || [] };
};

let pool = null;
async function loadFromDatabase() {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: DATABASE_URL, max: 2, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
  pool.on('error', err => console.error('英単語ランキングのDB接続エラー:', err.message));
  await pool.query('CREATE TABLE IF NOT EXISTS eitango_store (k text PRIMARY KEY, v jsonb NOT NULL)');
  const found = await pool.query("SELECT v FROM eitango_store WHERE k = 'db'");
  if (found.rows.length) adopt(found.rows[0].v);
}

// 読み込みが終わるまで API は待つ。DBにつながらないときは空の状態で動かし、保存はしない
// （空の内容で上書きして、残っている記録を消さないため）
let canSave = useFile;
const ready = useFile
  ? Promise.resolve()
  : loadFromDatabase().then(
      () => { canSave = true; console.log('英単語ランキング: データベースから読み込みました'); },
      err => console.error('英単語ランキングのDB読み込みに失敗（今回は保存しません）:', err.message));

if (useFile) {
  try { adopt(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); } catch { /* 初回起動、またはデータなし */ }
}

function writeFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
}
const writeDatabase = () => pool.query(
  "INSERT INTO eitango_store (k, v) VALUES ('db', $1::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
  [JSON.stringify(db)]);

let saveTimer = null;
function persist() {
  sealed = null;
  if (saveTimer || !canSave) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      if (useFile) writeFile(); else await writeDatabase();
    } catch (err) {
      console.error('英単語ランキングの保存に失敗:', err.message);
    }
  }, 500);
}

// ---- 控え（スナップショット）----
// サーバーの記録が消えたときのために、ランキング全体を暗号化した「控え」を生徒の端末に預ける。
// 中身を読めるのも作れるのもサーバーだけ（鍵は環境変数から作り、コードには書かない）。
const SNAP_SOURCE = process.env.EITANGO_SECRET || process.env.ANTHROPIC_API_KEY || '';
const SNAP_KEY = SNAP_SOURCE ? crypto.createHmac('sha256', SNAP_SOURCE).update('eitango-snapshot-v1').digest() : null;
const ID_PATTERN = /^[a-f0-9]{16,64}$/;

let sealed = null;
function sealSnapshot() {
  if (!SNAP_KEY) return '';
  if (sealed === null) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', SNAP_KEY, iv);
    const body = Buffer.concat([cipher.update(zlib.deflateSync(JSON.stringify(db))), cipher.final()]);
    sealed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }
  return sealed;
}
function openSnapshot(text) {
  if (!SNAP_KEY || typeof text !== 'string' || text.length < 40) return null;
  try {
    const raw = Buffer.from(text, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', SNAP_KEY, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    const snap = JSON.parse(zlib.inflateSync(plain, { maxOutputLength: 2 * 1024 * 1024 }).toString('utf8'));
    return snap && typeof snap.users === 'object' ? snap : null;
  } catch { return null; }
}
// 控えにいて、いまのサーバーにいない人を戻す。いまある記録のほうが新しければそのまま
function mergeSnapshot(snap) {
  let restored = 0;
  for (const id of Array.isArray(snap.removed) ? snap.removed : []) {
    if (!ID_PATTERN.test(id) || db.removed.includes(id)) continue;
    db.removed.push(id);
    delete db.users[id];
  }
  for (const [id, u] of Object.entries(snap.users)) {
    if (!ID_PATTERN.test(id) || db.removed.includes(id)) continue;
    if (!u || typeof u.name !== 'string' || typeof u.th !== 'string') continue;
    const current = db.users[id];
    if (!current) {
      if (Object.keys(db.users).length >= MAX_USERS) break;
      db.users[id] = u;
      restored++;
    } else if (current.th !== u.th) {
      current.th = u.th; // 記録が消えている間に登録し直された場合、もとの持ち主を優先する
      restored++;
    }
  }
  if (restored) persist();
  return restored;
}

const sha256 = text => crypto.createHash('sha256').update(String(text)).digest();
const sameSecret = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

function headerValue(req, name) {
  try { return decodeURIComponent(req.get(name) || ''); } catch { return ''; }
}

// 月曜はじまりの週ID（日本時間）。アプリ側の weekId() と同じ形式
function weekId() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
}

const toCount = (value, max) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : 0;
};

const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
function rateLimit(req, res, next) {
  const count = (hits.get(req.ip) || 0) + 1;
  hits.set(req.ip, count);
  if (count > RATE_LIMIT_PER_MINUTE) return res.status(429).json({ error: 'too_many_requests' });
  next();
}

function requireJoinCode(req, res, next) {
  if (JOIN_CODE && !sameSecret(headerValue(req, 'x-eitango-code'), JOIN_CODE)) {
    return res.status(401).json({ error: 'code_required' });
  }
  next();
}

const router = express.Router();
const api = express.Router();
const smallBody = express.json({ limit: '10kb' });
const snapshotBody = express.json({ limit: '400kb' });
api.use(rateLimit, (req, res, next) => (req.path === '/restore' ? snapshotBody : smallBody)(req, res, next));
api.use((req, res, next) => { ready.then(next); });

api.get('/ping', (req, res) => {
  res.json({ ok: true, needCode: Boolean(JOIN_CODE), admin: Boolean(ADMIN_CODE) });
});

api.post('/join', (req, res) => {
  if (JOIN_CODE && !sameSecret((req.body || {}).code || '', JOIN_CODE)) {
    return res.status(401).json({ error: 'code_required' });
  }
  res.json({ ok: true });
});

// body: { id, token, name, pts, wkId, wkPts, stamps }
api.post('/score', requireJoinCode, (req, res) => {
  const body = req.body || {};
  const id = String(body.id || '');
  const token = String(body.token || '');
  const name = String(body.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME);
  if (!ID_PATTERN.test(id) || token.length < 16 || token.length > 128 || !name) {
    return res.status(400).json({ error: 'bad_request' });
  }
  if (db.removed.includes(id)) return res.status(410).json({ error: 'removed' });

  const existing = db.users[id];
  if (existing) {
    if (!crypto.timingSafeEqual(Buffer.from(existing.th, 'hex'), sha256(token))) {
      return res.status(403).json({ error: 'forbidden' });
    }
  } else if (Object.keys(db.users).length >= MAX_USERS) {
    return res.status(507).json({ error: 'full' });
  }

  db.users[id] = {
    name,
    pts: toCount(body.pts, MAX_POINTS),
    wk: { id: String(body.wkId || '').slice(0, 12), pts: toCount(body.wkPts, MAX_POINTS) },
    stamps: toCount(body.stamps, 100000),
    th: existing ? existing.th : sha256(token).toString('hex'),
    at: Date.now(),
  };
  persist();
  res.json({ ok: true });
});

api.get('/ranking', requireJoinCode, (req, res) => {
  const week = weekId();
  const users = Object.entries(db.users).map(([id, u]) => ({
    id,
    name: u.name,
    pts: u.pts,
    wkPts: u.wk && u.wk.id === week ? u.wk.pts : 0,
    stamps: u.stamps || 0,
  }));
  res.json({ week, users, snap: sealSnapshot() });
});

// 生徒の端末が預かっている控えから、消えた記録を戻す
api.post('/restore', requireJoinCode, (req, res) => {
  const snap = openSnapshot((req.body || {}).snap);
  if (!snap) return res.status(400).json({ error: 'bad_snapshot' });
  res.json({ ok: true, restored: mergeSnapshot(snap) });
});

// 先生用：不適切なニックネームなどをランキングから外す
api.post('/remove', (req, res) => {
  if (!ADMIN_CODE || !sameSecret(headerValue(req, 'x-eitango-admin'), ADMIN_CODE)) {
    return res.status(401).json({ error: 'admin_required' });
  }
  const id = String((req.body || {}).id || '');
  if (!db.users[id]) return res.status(404).json({ error: 'not_found' });
  delete db.users[id];
  db.removed.push(id);
  persist();
  res.json({ ok: true });
});

router.get('/eitango', (req, res) => res.sendFile(path.join(__dirname, 'eitango-tatsujin.html')));
router.use('/api/eitango', api);

module.exports = router;
