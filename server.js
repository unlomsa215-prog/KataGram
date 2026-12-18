'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'katagram.db');
const ADMIN_PHONE = normPhone(process.env.ADMIN_PHONE || '');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const KINDS = ['gift', 'nft', 'username', 'number'];

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  badge TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS items(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chats(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'private'
);
CREATE TABLE IF NOT EXISTS members(
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created INTEGER NOT NULL
);
`);

// ---------- helpers ----------
function normPhone(s) {
  const d = String(s).replace(/\D/g, '');
  return (/^7\d{10}$/.test(d) || /^888\d{7}$/.test(d)) ? d : '';
}
function hashPass(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function checkPass(pw, stored) {
  const [salt, h] = stored.split(':');
  const t = crypto.scryptSync(pw, salt, 64);
  const b = Buffer.from(h, 'hex');
  return b.length === t.length && crypto.timingSafeEqual(t, b);
}
function makeUsername(base) {
  const root = (base || 'user').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24) || 'user';
  let u = root, n = 0;
  while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(u)) { n++; u = root + n; }
  return u;
}
function newSession(uid) {
  const t = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, created) VALUES(?,?,?)').run(t, uid, Date.now());
  return t;
}
function userView(u, self) {
  const items = db.prepare('SELECT id, kind, value FROM items WHERE user_id = ? ORDER BY id').all(u.id);
  const v = { id: u.id, name: u.name, username: u.username, badge: u.badge || '', admin: !!u.is_admin, items };
  if (self) v.phone = u.phone;
  return v;
}
function isMember(chatId, uid) {
  return !!db.prepare('SELECT 1 FROM members WHERE chat_id = ? AND user_id = ?').get(chatId, uid);
}
function userFromToken(t) {
  if (!t) return null;
  return db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(t) || null;
}
function auth(req, res, next) {
  const u = userFromToken((req.headers.authorization || '').replace(/^Bearer /, ''));
  if (!u) return res.status(401).json({ error: 'Нужен вход' });
  req.user = u;
  next();
}
function admin(req, res, next) {
  auth(req, res, () => {
    if (!req.user.is_admin) return res.status(403).json({ error: 'Только для админа' });
    next();
  });
}

// ---------- админ создаётся из переменных окружения ----------
function bootstrapAdmin() {
  if (!ADMIN_PHONE || !ADMIN_PASSWORD) {
    console.log('ADMIN_PHONE или ADMIN_PASSWORD не заданы: админ не создан');
    return;
  }
  const hash = hashPass(ADMIN_PASSWORD);
  const row = db.prepare('SELECT id FROM users WHERE phone = ?').get(ADMIN_PHONE);
  if (row) {
    db.prepare('UPDATE users SET pass_hash = ?, is_admin = 1 WHERE id = ?').run(hash, row.id);
  } else {
    db.prepare('INSERT INTO users(phone, name, username, pass_hash, is_admin, created) VALUES(?,?,?,?,1,?)')
      .run(ADMIN_PHONE, 'Admin', makeUsername('admin'), hash, Date.now());
  }
  console.log('Админ готов');
}

// ---------- HTTP ----------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true }));

app.post('/api/register', (req, res) => {
  const phone = normPhone(req.body.phone);
  const name = String(req.body.name || '').trim().slice(0, 32);
  const pw = String(req.body.password || '');
  if (!phone) return res.status(400).json({ error: 'Номер: +7 и 10 цифр или +888 88 88 888' });
  if (!name) return res.status(400).json({ error: 'Введите имя' });
  if (pw.length < 6) return res.status(400).json({ error: 'Пароль: не короче 6 символов' });
  if (ADMIN_PHONE && phone === ADMIN_PHONE) return res.status(409).json({ error: 'Этот номер занят' });
  if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(phone)) {
    return res.status(409).json({ error: 'Такой номер уже зарегистрирован' });
  }
  const info = db.prepare('INSERT INTO users(phone, name, username, pass_hash, created) VALUES(?,?,?,?,?)')
    .run(phone, name, makeUsername(name), hashPass(pw), Date.now());
  res.json({ token: newSession(info.lastInsertRowid) });
});

app.post('/api/login', (req, res) => {
  const phone = normPhone(req.body.phone);
  const pw = String(req.body.password || '');
  const u = phone ? db.prepare('SELECT * FROM users WHERE phone = ?').get(phone) : null;
  if (!u || !checkPass(pw, u.pass_hash)) return res.status(401).json({ error: 'Неверный номер или пароль' });
  res.json({ token: newSession(u.id) });
});

app.post('/api/logout', auth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run((req.headers.authorization || '').replace(/^Bearer /, ''));
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json(userView(req.user, true)));

app.get('/api/users', auth, (req, res) => {
  const q = '%' + String(req.query.q || '').toLowerCase() + '%';
  const rows = db.prepare('SELECT * FROM users WHERE id <> ? AND (lower(name) LIKE ? OR lower(username) LIKE ?) LIMIT 30')
    .all(req.user.id, q, q);
  res.json(rows.map(u => userView(u, false)));
});

function chatTitle(c, meId) {
  if (c.kind === 'group') return c.title;
  const o = db.prepare('SELECT u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.chat_id = ? AND m.user_id <> ?')
    .get(c.id, meId);
  return o ? o.name : 'Чат';
}

app.get('/api/chats', auth, (req, res) => {
  const rows = db.prepare(`SELECT c.id, c.title, c.kind FROM chats c
    JOIN members m ON m.chat_id = c.id AND m.user_id = ? ORDER BY c.id DESC`).all(req.user.id);
  res.json(rows.map(c => ({
    id: c.id,
    kind: c.kind,
    title: chatTitle(c, req.user.id),
    last: db.prepare('SELECT text, created, user_id FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1').get(c.id) || null
  })));
});

app.post('/api/chats', auth, (req, res) => {
  const other = Number(req.body.userId);
  if (!other || other === req.user.id) return res.status(400).json({ error: 'Неверный собеседник' });
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(other)) return res.status(404).json({ error: 'Пользователь не найден' });
  const existing = db.prepare(`SELECT c.id FROM chats c
    JOIN members a ON a.chat_id = c.id AND a.user_id = ?
    JOIN members b ON b.chat_id = c.id AND b.user_id = ?
    WHERE c.kind = 'private' LIMIT 1`).get(req.user.id, other);
  if (existing) return res.json({ id: existing.id });
  const id = db.transaction(() => {
    const cid = db.prepare("INSERT INTO chats(title, kind) VALUES('', 'private')").run().lastInsertRowid;
    db.prepare('INSERT INTO members(chat_id, user_id) VALUES(?,?),(?,?)').run(cid, req.user.id, cid, other);
    return cid;
  })();
  res.json({ id });
});

app.get('/api/chats/:id/messages', auth, (req, res) => {
  const id = Number(req.params.id);
  if (!isMember(id, req.user.id)) return res.status(403).json({ error: 'Нет доступа' });
  const rows = db.prepare(`SELECT m.id, m.chat_id, m.user_id, m.text, m.created, u.name, u.username, u.badge
    FROM messages m JOIN users u ON u.id = m.user_id WHERE m.chat_id = ? ORDER BY m.id DESC LIMIT 100`).all(id);
  res.json(rows.reverse());
});

// ---------- админ-API ----------
app.get('/api/admin/users', admin, (req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY id').all().map(u => userView(u, true)));
});

app.post('/api/admin/grant', admin, (req, res) => {
  const uid = Number(req.body.userId);
  const kind = String(req.body.kind || '');
  const value = String(req.body.value || '').trim().slice(0, 64);
  if (!KINDS.includes(kind) || !value) return res.status(400).json({ error: 'Выберите тип и значение' });
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid)) return res.status(404).json({ error: 'Нет пользователя' });
  if ((kind === 'username' || kind === 'number') &&
      db.prepare('SELECT 1 FROM items WHERE kind = ? AND value = ?').get(kind, value)) {
    return res.status(409).json({ error: 'Уже выдано другому пользователю' });
  }
  db.prepare('INSERT INTO items(user_id, kind, value, created) VALUES(?,?,?,?)').run(uid, kind, value, Date.now());
  res.json({ ok: true });
});

app.post('/api/admin/revoke', admin, (req, res) => {
  db.prepare('DELETE FROM items WHERE id = ?').run(Number(req.body.itemId));
  res.json({ ok: true });
});

app.post('/api/admin/badge', admin, (req, res) => {
  db.prepare('UPDATE users SET badge = ? WHERE id = ?')
    .run(String(req.body.badge || '').slice(0, 16), Number(req.body.userId));
  res.json({ ok: true });
});

// ---------- сообщения в реальном времени ----------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

io.use((socket, next) => {
  const u = userFromToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!u) return next(new Error('auth'));
  socket.user = u;
  next();
});

io.on('connection', socket => {
  socket.join('user:' + socket.user.id);
  socket.on('send', (data, ack) => {
    const chatId = Number((data || {}).chatId);
    const text = String((data || {}).text || '').trim().slice(0, 4000);
    if (!text || !isMember(chatId, socket.user.id)) return ack && ack({ error: 'Нельзя отправить' });
    const now = Date.now();
    const r = db.prepare('INSERT INTO messages(chat_id, user_id, text, created) VALUES(?,?,?,?)')
      .run(chatId, socket.user.id, text, now);
    const msg = {
      id: r.lastInsertRowid, chat_id: chatId, user_id: socket.user.id, text, created: now,
      name: socket.user.name, username: socket.user.username, badge: socket.user.badge || ''
    };
    db.prepare('SELECT user_id FROM members WHERE chat_id = ?').all(chatId)
      .forEach(m => io.to('user:' + m.user_id).emit('message', msg));
    if (ack) ack({ ok: true, id: msg.id });
  });
});

bootstrapAdmin();
server.listen(PORT, () => console.log('KataGram сервер запущен на порту ' + PORT));
