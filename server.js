const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- 데이터베이스 ----------
const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    stock_name TEXT NOT NULL,
    expected_price TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES reports(id),
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL
  );
`);

// ---------- 파일 업로드 ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}`);
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 5 }, // 파일당 20MB, 최대 5개
});

// ---------- 앱 설정 ----------
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(
  session({
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 },
  })
);

function requireLogin(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: '로그인이 필요합니다.' });
  next();
}

// ---------- 인증 API ----------
app.post('/api/register', (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const displayName = (req.body.displayName || '').trim() || username;
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) {
    return res.status(400).json({ error: '아이디는 3~30자의 영문/숫자/._- 만 사용할 수 있습니다.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: '비밀번호는 6자 이상이어야 합니다.' });
  }
  try {
    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare('INSERT INTO users (username, password_hash, display_name) VALUES (?, ?, ?)')
      .run(username, hash, displayName);
    req.session.userId = info.lastInsertRowid;
    req.session.username = username;
    req.session.displayName = displayName;
    res.json({ ok: true, user: { username, displayName } });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
    }
    throw e;
  }
});

app.post('/api/login', (req, res) => {
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.' });
  }
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.displayName = user.display_name;
  res.json({ ok: true, user: { username: user.username, displayName: user.display_name } });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', (req, res) => {
  if (!req.session.userId) return res.json({ user: null });
  res.json({
    user: { username: req.session.username, displayName: req.session.displayName },
  });
});

// ---------- 리포트 API ----------
app.post('/api/reports', requireLogin, upload.array('files', 5), (req, res) => {
  const stockName = (req.body.stockName || '').trim();
  const expectedPrice = (req.body.expectedPrice || '').trim();
  const description = (req.body.description || '').trim();
  if (!stockName || !expectedPrice) {
    return res.status(400).json({ error: '종목과 예상가격은 필수 입력 항목입니다.' });
  }
  const insertReport = db.prepare(
    'INSERT INTO reports (user_id, stock_name, expected_price, description) VALUES (?, ?, ?, ?)'
  );
  const insertAttachment = db.prepare(
    'INSERT INTO attachments (report_id, original_name, stored_name, size) VALUES (?, ?, ?, ?)'
  );
  const tx = db.transaction(() => {
    const info = insertReport.run(req.session.userId, stockName, expectedPrice, description);
    for (const f of req.files || []) {
      const originalName = Buffer.from(f.originalname, 'latin1').toString('utf8');
      insertAttachment.run(info.lastInsertRowid, originalName, f.filename, f.size);
    }
    return info.lastInsertRowid;
  });
  res.json({ ok: true, reportId: tx() });
});

app.get('/api/reports', requireLogin, (req, res) => {
  const mineOnly = req.query.scope === 'mine';
  const rows = db
    .prepare(
      `SELECT r.id, r.stock_name, r.expected_price, r.description, r.created_at,
              u.username, u.display_name
       FROM reports r JOIN users u ON u.id = r.user_id
       ${mineOnly ? 'WHERE r.user_id = ?' : ''}
       ORDER BY r.id DESC LIMIT 200`
    )
    .all(...(mineOnly ? [req.session.userId] : []));
  const attStmt = db.prepare(
    'SELECT id, original_name, size FROM attachments WHERE report_id = ?'
  );
  res.json({
    reports: rows.map((r) => ({
      id: r.id,
      stockName: r.stock_name,
      expectedPrice: r.expected_price,
      description: r.description,
      createdAt: r.created_at,
      author: r.display_name || r.username,
      username: r.username,
      attachments: attStmt.all(r.id).map((a) => ({
        id: a.id,
        name: a.original_name,
        size: a.size,
      })),
    })),
  });
});

app.get('/api/attachments/:id', requireLogin, (req, res) => {
  const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id);
  if (!att) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  res.download(path.join(UPLOAD_DIR, att.stored_name), att.original_name);
});

// 업로드 크기 초과 등 multer 오류 처리
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `파일 업로드 오류: ${err.message}` });
  }
  console.error(err);
  res.status(500).json({ error: '서버 오류가 발생했습니다.' });
});

app.listen(PORT, () => {
  console.log(`종목 리포트 웹 서버 실행 중: http://localhost:${PORT}`);
});
