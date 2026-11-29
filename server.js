const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const QRCode = require('qrcode');

const app = express();
const port = Number(process.env.PORT || 3000);
const appTimeZone = process.env.APP_TIME_ZONE || 'Asia/Manila';
const dayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: appTimeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: appTimeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});
const adminEmail = String(process.env.ADMIN_EMAIL || 'arlrelandm@gmail.com').trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD;
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (process.env.VERCEL && !process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set; admin sessions may not survive Vercel instance changes.');
}
const databasePath = process.env.VERCEL
  ? '/tmp/tracker.db'
  : path.join(__dirname, 'tracker.db');
const database = new DatabaseSync(databasePath);

if (process.env.VERCEL || process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

database.exec('PRAGMA journal_mode = WAL');
database.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    daily_key TEXT,
    qr_token TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1,
    current_ip TEXT,
    current_area TEXT,
    time_in TEXT,
    time_out TEXT,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS routers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_address TEXT NOT NULL UNIQUE,
    area_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    daily_key TEXT NOT NULL,
    current_ip TEXT,
    current_area TEXT,
    time_in TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    time_out TEXT,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    legacy_user_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
  );
`);

const userColumns = database.prepare('PRAGMA table_info(users)').all().map((column) => column.name);
if (!userColumns.includes('email')) database.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
if (!userColumns.includes('daily_key')) database.exec('ALTER TABLE users ADD COLUMN daily_key TEXT');
if (!userColumns.includes('time_in')) database.exec('ALTER TABLE users ADD COLUMN time_in TEXT');
if (!userColumns.includes('time_out')) database.exec('ALTER TABLE users ADD COLUMN time_out TEXT');
const visitColumns = database.prepare('PRAGMA table_info(visits)').all().map((column) => column.name);
if (!visitColumns.includes('legacy_user_id')) database.exec('ALTER TABLE visits ADD COLUMN legacy_user_id INTEGER');
if (!visitColumns.includes('last_seen_at')) {
  database.exec('ALTER TABLE visits ADD COLUMN last_seen_at TEXT');
  database.exec('UPDATE visits SET last_seen_at = COALESCE(time_out, time_in, CURRENT_TIMESTAMP) WHERE last_seen_at IS NULL');
}
database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_email_daily_key
  ON users (email, daily_key)
  WHERE email <> '' AND daily_key IS NOT NULL
`);
database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS visits_one_open_per_user_day
  ON visits (user_id, daily_key)
  WHERE time_out IS NULL
`);
database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS visits_legacy_user_id
  ON visits (legacy_user_id)
  WHERE legacy_user_id IS NOT NULL
`);

const legacyUsers = database.prepare(`
  SELECT id, daily_key, current_ip, current_area, time_in, time_out
  FROM users
  WHERE (time_in IS NOT NULL OR time_out IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM visits WHERE visits.legacy_user_id = users.id)
`).all();
const insertLegacyVisit = database.prepare(`
  INSERT INTO visits (user_id, daily_key, current_ip, current_area, time_in, time_out, legacy_user_id)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
legacyUsers.forEach((user) => {
  const timestamp = user.time_in || user.time_out;
  const dailyKey = user.daily_key || currentDayKey(new Date(`${timestamp.replace(' ', 'T')}Z`));
  insertLegacyVisit.run(
    user.id,
    dailyKey,
    user.current_ip,
    user.current_area,
    timestamp,
    user.time_out,
    user.id
  );
});

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
  throw new Error('ADMIN_EMAIL must be a valid email address.');
}

let admin = database.prepare('SELECT id FROM admins WHERE username = ?').get(adminEmail);
if (!admin) {
  admin = database.prepare('SELECT id FROM admins ORDER BY id LIMIT 1').get();
  if (admin) {
    database.prepare('UPDATE admins SET username = ? WHERE id = ?').run(adminEmail, admin.id);
  } else {
    if (adminPassword) {
      const result = database.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)')
        .run(adminEmail, bcrypt.hashSync(adminPassword, 12));
      admin = { id: result.lastInsertRowid };
      console.log(`Created admin "${adminEmail}".`);
    } else {
      console.warn('ADMIN_PASSWORD is not set; admin login is disabled until it is configured.');
    }
  }
}
if (admin && adminPassword) {
  database.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(adminPassword, 12), admin.id);
}

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieSession({
  name: 'qr-area-session',
  keys: [sessionSecret],
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production'
}));
app.use(express.static(path.join(__dirname, 'public')));

function getClientIp(request) {
  if (process.env.TRUST_PROXY === '1' && request.headers['x-forwarded-for']) {
    return request.headers['x-forwarded-for'].split(',')[0].trim();
  }
  return (request.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function validIpv4(value) {
  const parts = String(value).trim().split('.');
  return parts.length === 4 && parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

function requireAdmin(request, response, next) {
  if (!request.session.adminId) return response.status(401).json({ error: 'Admin login required.' });
  next();
}

function asyncRoute(handler) {
  return (request, response, next) => handler(request, response).catch(next);
}

function areaForIp(ip) {
  const router = database.prepare('SELECT area_name FROM routers WHERE ip_address = ?').get(ip);
  return router ? router.area_name : 'Unmapped';
}

function updateVisitorLocation(userId, dailyKey, ip) {
  const area = areaForIp(ip);
  database.prepare(`
    UPDATE users SET current_ip = ?, current_area = ?, last_seen_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(ip, area, userId);
  database.prepare(`
    UPDATE visits SET current_ip = ?, current_area = ?, last_seen_at = CURRENT_TIMESTAMP
    WHERE user_id = ? AND daily_key = ? AND time_out IS NULL
  `).run(ip, area, userId, dailyKey);
  return area;
}

function localDateParts(date, formatter = dayFormatter) {
  return Object.fromEntries(formatter.formatToParts(date)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, Number(part.value)]));
}

function currentDayKey(date = new Date()) {
  const { year, month, day } = localDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nextLocalMidnight() {
  const today = localDateParts(new Date());
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const target = Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate());
  let timestamp = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = localDateParts(new Date(timestamp), dateTimeFormatter);
    const representedAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const adjustment = target - representedAsUtc;
    timestamp += adjustment;
    if (adjustment === 0) break;
  }
  return new Date(timestamp);
}

async function qrResponse(user) {
  return {
    id: user.id,
    name: user.name,
    token: user.qr_token,
    qrImageData: await QRCode.toDataURL(user.qr_token, { width: 240, margin: 2 }),
    expiresAt: nextLocalMidnight().toISOString()
  };
}

app.post('/api/register', asyncRoute(async (request, response) => {
  const name = String(request.body.name || '').trim();
  const email = String(request.body.email || '').trim().toLowerCase();
  if (!name || name.length > 100) return response.status(400).json({ error: 'Enter a name between 1 and 100 characters.' });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ error: 'Enter a valid email address.' });
  }
  const dailyKey = currentDayKey();
  const ip = getClientIp(request);
  const area = areaForIp(ip);
  let user = database.prepare('SELECT id, name, qr_token FROM users WHERE email = ? AND daily_key = ?').get(email, dailyKey);
  let created = !user;
  const token = user ? user.qr_token : crypto.randomBytes(24).toString('base64url');

  if (!user) {
    try {
      const result = database.prepare(`
        INSERT INTO users (name, email, daily_key, qr_token, current_ip, current_area)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(name, email, dailyKey, token, ip, area);
      user = { id: result.lastInsertRowid, name, qr_token: token };
    } catch (error) {
      if (error.code !== 'SQLITE_CONSTRAINT_UNIQUE') throw error;
      user = database.prepare('SELECT id, name, qr_token FROM users WHERE email = ? AND daily_key = ?').get(email, dailyKey);
      if (!user) throw error;
      created = false;
    }
  }

  updateVisitorLocation(user.id, dailyKey, ip);
  response.status(created ? 201 : 200).json(await qrResponse(user));
}));

app.get('/api/qr/:token.png', (request, response) => {
  const user = database.prepare('SELECT name, qr_token, daily_key FROM users WHERE qr_token = ?').get(request.params.token);
  if (!user) return response.status(404).json({ error: 'QR code not found.' });
  if (user.daily_key !== currentDayKey()) {
    return response.status(410).json({ error: 'This QR code expired at midnight.' });
  }
  QRCode.toBuffer(user.qr_token, { width: 240, margin: 2 })
    .then((image) => {
      if (request.query.download === '1') {
        const safeName = user.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'visitor';
        response.attachment(`area-qr-${safeName}.png`);
      }
      response.type('png').send(image);
    })
    .catch((error) => {
      console.error('Could not generate QR code image.', error);
      response.status(500).json({ error: 'Could not generate the QR code image. Please try again.' });
    });
});

app.post('/api/admin/scan', requireAdmin, (request, response) => {
  const token = String(request.body.token || '');
  const user = database.prepare('SELECT id, name, daily_key, current_ip, current_area FROM users WHERE qr_token = ?').get(token);
  if (!user) return response.status(404).json({ error: 'QR code not found.' });
  if (user.daily_key !== currentDayKey()) return response.status(410).json({ error: 'This QR code expired at midnight.' });
  const openVisit = database.prepare(`
    SELECT id FROM visits WHERE user_id = ? AND daily_key = ? AND time_out IS NULL
  `).get(user.id, user.daily_key);
  if (openVisit) {
    database.prepare('UPDATE visits SET time_out = CURRENT_TIMESTAMP WHERE id = ?').run(openVisit.id);
    return response.json({ action: 'time_out', visitId: openVisit.id, name: user.name });
  }
  const visit = database.prepare(`
    INSERT INTO visits (user_id, daily_key, current_ip, current_area, time_in, last_seen_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(user.id, user.daily_key, user.current_ip, user.current_area);
  response.status(201).json({ action: 'time_in', visitId: visit.lastInsertRowid, name: user.name });
});

app.get('/api/admin/me', (request, response) => response.json({ authenticated: Boolean(request.session.adminId) }));

app.post('/api/access', asyncRoute(async (request, response) => {
  const email = String(request.body.email || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (email === adminEmail) return response.json({ requiresPassword: true });

  const user = database.prepare('SELECT id, name, qr_token, daily_key FROM users WHERE email = ? AND daily_key = ?').get(email, currentDayKey());
  if (!user) return response.json({ requiresPassword: false });
  updateVisitorLocation(user.id, user.daily_key, getClientIp(request));
  response.json({ requiresPassword: false, registration: await qrResponse(user) });
}));

app.post('/api/visitor/heartbeat', (request, response) => {
  const token = String(request.body.token || '');
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    return response.status(400).json({ error: 'Provide a valid visitor QR token.' });
  }
  const user = database.prepare('SELECT id, daily_key FROM users WHERE qr_token = ?').get(token);
  if (!user) return response.status(404).json({ error: 'Visitor QR code not found.' });
  if (user.daily_key !== currentDayKey()) {
    return response.status(410).json({ error: 'Visitor QR code expired.' });
  }
  const area = updateVisitorLocation(user.id, user.daily_key, getClientIp(request));
  response.json({ ok: true, area });
});

app.post('/api/admin/login', (request, response) => {
  const email = String(request.body.email || '').trim().toLowerCase();
  const password = String(request.body.password || '');
  const admin = email === adminEmail
    ? database.prepare('SELECT id, password_hash FROM admins WHERE username = ?').get(adminEmail)
    : null;
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    return response.status(401).json({ error: 'Invalid email or password.' });
  }
  request.session.adminId = admin.id;
  response.json({ ok: true });
});

app.post('/api/admin/logout', requireAdmin, (request, response) => {
  request.session = null;
  response.json({ ok: true });
});

app.get('/api/admin/routers', requireAdmin, (request, response) => {
  response.json(database.prepare('SELECT id, ip_address AS ipAddress, area_name AS areaName FROM routers ORDER BY id').all());
});

app.post('/api/admin/routers', requireAdmin, (request, response) => {
  const ipAddress = String(request.body.ipAddress || '').trim();
  const areaName = String(request.body.areaName || '').trim();
  if (!validIpv4(ipAddress) || !areaName || areaName.length > 100) {
    return response.status(400).json({ error: 'Provide a valid IPv4 address and area name.' });
  }
  try {
    const result = database.prepare('INSERT INTO routers (ip_address, area_name) VALUES (?, ?)').run(ipAddress, areaName);
    response.status(201).json({ id: result.lastInsertRowid, ipAddress, areaName });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return response.status(409).json({ error: 'That router IP is already configured.' });
    throw error;
  }
});

app.delete('/api/admin/routers/:id', requireAdmin, (request, response) => {
  database.prepare('DELETE FROM routers WHERE id = ?').run(Number(request.params.id));
  response.status(204).end();
});

app.get('/api/admin/active-users', requireAdmin, (request, response) => {
  const dailyKey = currentDayKey();
  response.json(database.prepare(`
    SELECT users.id, users.name,
      CASE
        WHEN visits.last_seen_at IS NULL OR datetime(visits.last_seen_at) < datetime('now', '-60 seconds')
        THEN 'Disconnected'
        ELSE visits.current_area
      END AS currentArea,
      visits.current_ip AS currentIp,
      visits.time_in AS timeIn, visits.time_out AS timeOut
    FROM visits JOIN users ON users.id = visits.user_id
    WHERE visits.daily_key = ? AND visits.time_out IS NULL ORDER BY visits.id
  `).all(dailyKey));
});

app.get('/api/admin/records', requireAdmin, (request, response) => {
  const date = String(request.query.date || '');
  if (date !== 'all' && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return response.status(400).json({ error: 'Provide a date in YYYY-MM-DD format or use all.' });
  }
  const today = currentDayKey();
  const query = `
    SELECT visits.id, users.name, visits.current_area AS currentArea, visits.current_ip AS currentIp,
      visits.time_in AS timeIn, visits.time_out AS timeOut
    FROM visits JOIN users ON users.id = visits.user_id
    WHERE (visits.time_out IS NOT NULL OR visits.daily_key < ?)
    ${date === 'all' ? '' : 'AND visits.daily_key = ?'}
    ORDER BY visits.id DESC
  `;
  response.json(date === 'all'
    ? database.prepare(query).all(today)
    : database.prepare(query).all(today, date));
});

app.delete('/api/admin/records/:id', requireAdmin, (request, response) => {
  const id = Number(request.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return response.status(400).json({ error: 'Provide a valid visit record ID.' });
  }
  const result = database.prepare('DELETE FROM visits WHERE id = ?').run(id);
  if (!result.changes) return response.status(404).json({ error: 'Visit record not found.' });
  response.status(204).end();
});

app.get('*', (request, response) => response.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(port, '0.0.0.0', () => {
  console.log(`QR area tracker running at http://localhost:${port}`);
});
