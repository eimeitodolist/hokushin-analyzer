'use strict';

// 英単語アプリ「EIMEI丸 英単語の達人」のランキング用サーバー。
// 預かるのはニックネームとポイントだけ。問題ごとの記録は各生徒の端末に残る。
// サーバーのデータが消えても、生徒がアプリを開くたびに端末から送り直されて元に戻る。

const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const express = require('express');

const DATA_DIR  = process.env.EITANGO_DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'eitango.json');
const JOIN_CODE  = process.env.EITANGO_CODE || '';   // 生徒用の合言葉（未設定ならだれでも参加できる）
const ADMIN_CODE = process.env.EITANGO_ADMIN || '';  // 先生用の合言葉（未設定なら削除機能は使えない）

const MAX_USERS = 500;
const MAX_NAME = 10;
const MAX_POINTS = 10000000;
const RATE_LIMIT_PER_MINUTE = 120;

let db = { users: {}, removed: [] };
try {
  const loaded = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (loaded && loaded.users) db = { users: loaded.users, removed: loaded.removed || [] };
} catch { /* 初回起動、またはデータなし */ }

let saveTimer = null;
function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(db));
      fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
    } catch (err) {
      console.error('英単語ランキングの保存に失敗:', err.message);
    }
  }, 500);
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
api.use(rateLimit, express.json({ limit: '10kb' }));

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
  if (!/^[a-f0-9]{16,64}$/.test(id) || token.length < 16 || token.length > 128 || !name) {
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
  res.json({ week, users });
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
