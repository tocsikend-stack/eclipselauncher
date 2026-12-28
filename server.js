// Load .env from the site folder before anything else.
// Node does not read .env by default, so `node server.js` (pm2, systemd) works too.
(function loadEnvFile() {
  try {
    const fs0 = require('fs');
    const path0 = require('path');
    const raw = fs0.readFileSync(path0.join(__dirname, '.env'), 'utf8').replace(/^\uFEFF/, '');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
      if (process.env[m[1]] === undefined || process.env[m[1]] === '') process.env[m[1]] = v;
    }
  } catch {}
})();

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const accounts = require('./accounts');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || crypto.randomBytes(18).toString('base64url');
const TOKEN_SECRET = process.env.SITE_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.ADMIN_PASSWORD) console.warn('[Eclipse] ADMIN_PASSWORD не задан. Пароль админ-панели на этот запуск: ' + ADMIN_PASSWORD);
if (!process.env.SITE_SECRET) console.warn('[Eclipse] SITE_SECRET не задан. Сессии сбросятся при перезапуске сайта.');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'content.json');
const DOWNLOAD_DIR = path.join(DATA_DIR, 'downloads');
const INSTALLER_PATH = path.join(DOWNLOAD_DIR, 'EclipseLauncher-Setup.exe');
const INSTALLER_META = path.join(DATA_DIR, 'installer.json');
const DOWNLOADS_COUNT_FILE = path.join(DATA_DIR, 'downloads_count.json');

const DEFAULTS = {
  title: 'EclipseLauncher',
  subtitle: 'Сборки Minecraft с модами, скинами и визуалами',
  heroText: 'Скачайте лаунчер, установите и играйте. Основа проекта в Telegram.',
  badgeText: 'Релиз совсем скоро · 30 декабря',
  releaseDate: '2026-12-30',
  launcherVersion: '1.0.0',
  telegramUrl: 'https://t.me/eclipselaunch',
  downloadEnabled: false,
  downloadUrl: '/api/download',
  dlLabel: 'Скачать лаунчер',
  tgLabel: 'Telegram канал',
  ctaTitle: 'Готовы начать?',
  ctaText: 'Скачайте EclipseLauncher, установите и играйте. Новости и общение — в нашем Telegram.',
  footerText: 'Все права защищены.',
  changelog: [
    'Релиз 30 декабря: стабильная сборка.',
    'Добавлены Forge и NeoForge.',
    'Облачное хранение аккаунтов и профилей.',
    'Новые скины, кейс и раздел «О нас».'
  ],
  stats: [
    { value: 'Fabric', label: 'и ванильные сборки' },
    { value: 'Forge · NeoForge', label: 'установка в один клик' },
    { value: 'Скины и кейс', label: 'визуалы для игроков' }
  ],
  features: [
    { title: 'Версии в один клик', text: 'Ванильные версии, Fabric, Forge и NeoForge. Лаунчер сам скачает установщик и подготовит игру.' },
    { title: 'Аккаунты под защитой', text: 'Профили и настройки хранятся в облаке. При переустановке данные восстановятся сами.' },
    { title: 'Скины и каталог', text: 'Магазин скинов, кейс с прокруткой и недавние импорты. Одевайте скин в один клик.' },
    { title: 'Визуалы Eclipse', text: 'Мод Eclipse Visuals добавляет в игру скины и эффекты. Доступ открывается в лаунчере.' },
    { title: 'Понятный интерфейс', text: 'Ничего лишнего. Версии, аккаунт, скины и новости — на своих местах.' },
    { title: 'Чистая установка', text: 'Установщик сам удаляет старую версию лаунчера и ставит свежую. Файлы игры не трогает.' }
  ],
  steps: [
    { title: 'Создайте аккаунт на сайте', text: 'Регистрация занимает минуту. Этот же аккаунт подойдёт для входа в лаунчер.' },
    { title: 'Установите лаунчер', text: 'Старая версия удалится сама. Данные игры и ваши моды останутся на месте.' },
    { title: 'Выберите версию', text: 'Войдите в аккаунт, выберите Fabric, Forge или NeoForge и запустите игру.' }
  ],
  footerLinks: [
    { label: 'Telegram канал', url: 'https://t.me/eclipselaunch' },
    { label: 'Telegram основателя', url: 'https://t.me/Eclipse_HS' },
    { label: 'Telegram тех. админа', url: 'https://t.me/eclipsetocs' }
  ],
};

function str(v, fallback, max) {
  if (v == null || v === '') return fallback == null ? '' : fallback;
  return String(v).slice(0, max || 1000);
}

function fixUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s.slice(0, 500);
  return 'https://' + s.slice(0, 490);
}

function fixPairList(list, keyA, keyB, max) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, max).map((x) => ({
    [keyA]: str(x && x[keyA], '', 80).trim(),
    [keyB]: keyB === 'url' ? fixUrl(x && x.url) : str(x && x[keyB], '', 300).trim(),
  })).filter((x) => x[keyA] || x[keyB]);
}

function fixLinks(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 12).map((x) => ({ label: str(x && x.label, 'Ссылка', 60).trim() || 'Ссылка', url: fixUrl(x && x.url) })).filter((x) => x.url);
}

function normalize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULTS };
  out.title = str(r.title, DEFAULTS.title, 80).trim() || DEFAULTS.title;
  out.subtitle = str(r.subtitle, DEFAULTS.subtitle, 240);
  out.heroText = str(r.heroText, DEFAULTS.heroText, 500);
  out.badgeText = str(r.badgeText, DEFAULTS.badgeText, 120);
  out.releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(String(r.releaseDate || '')) ? r.releaseDate : DEFAULTS.releaseDate;
  out.launcherVersion = str(r.launcherVersion, DEFAULTS.launcherVersion, 40).trim() || DEFAULTS.launcherVersion;
  out.telegramUrl = fixUrl(r.telegramUrl) || DEFAULTS.telegramUrl;
  out.downloadEnabled = r.downloadEnabled === true;
  out.downloadUrl = '/api/download';
  out.dlLabel = str(r.dlLabel, DEFAULTS.dlLabel, 40);
  out.tgLabel = str(r.tgLabel, DEFAULTS.tgLabel, 40);
  out.ctaTitle = str(r.ctaTitle, DEFAULTS.ctaTitle, 120);
  out.ctaText = str(r.ctaText, DEFAULTS.ctaText, 400);
  out.footerText = str(r.footerText, DEFAULTS.footerText, 200);
  out.changelog = Array.isArray(r.changelog) ? r.changelog.map((x) => str(x, '', 300).trim()).filter(Boolean).slice(0, 30) : DEFAULTS.changelog.slice();
  out.stats = fixPairList(r.stats, 'value', 'label', 6) || DEFAULTS.stats.slice();
  out.features = fixPairList(r.features, 'title', 'text', 12) || DEFAULTS.features.slice();
  out.steps = fixPairList(r.steps, 'title', 'text', 8) || DEFAULTS.steps.slice();
  out.footerLinks = fixLinks(r.footerLinks) || DEFAULTS.footerLinks.slice();
  return out;
}

function readContent() {
  try {
    return normalize(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
  } catch {
    return normalize({});
  }
}

function writeContent(d) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2));
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const buf = fs.readFileSync(file);
  h.update(buf);
  return h.digest('hex');
}

function readInstallerMeta() {
  try {
    const m = JSON.parse(fs.readFileSync(INSTALLER_META, 'utf8'));
    if (m && typeof m === 'object') return { filename: m.filename || 'EclipseLauncher-Setup.exe', size: Number(m.size) || 0, sha256: m.sha256 || null, updatedAt: m.updatedAt || null };
  } catch {}
  let stat = null;
  try { stat = fs.statSync(INSTALLER_PATH); } catch {}
  let sha = null;
  try { if (stat) sha = sha256File(INSTALLER_PATH); } catch {}
  return { filename: 'EclipseLauncher-Setup.exe', size: stat ? stat.size : 0, sha256: sha, updatedAt: stat ? stat.mtime.toISOString() : null };
}

function writeInstallerMeta(m) {
  fs.writeFileSync(INSTALLER_META, JSON.stringify(m, null, 2));
}

function readDownloadCount() {
  try {
    const d = JSON.parse(fs.readFileSync(DOWNLOADS_COUNT_FILE, 'utf8'));
    return Number(d && d.count) || 0;
  } catch {
    return 0;
  }
}

function incrementDownloadCount() {
  try {
    const n = readDownloadCount() + 1;
    fs.writeFileSync(DOWNLOADS_COUNT_FILE, JSON.stringify({ count: n }));
  } catch {}
}

/* ---------- auth tokens ---------- */

function signToken(accountId) {
  const payload = Buffer.from(JSON.stringify({ id: accountId, exp: Date.now() + 30 * 86400000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}

function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!p || !p.id || !p.exp || p.exp < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

async function currentAccount(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const p = verifyToken(token);
  if (!p) return null;
  return accounts.getById(p.id);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function checkAdmin(req, res, next) {
  if (safeEqual(req.headers['x-admin-password'], ADMIN_PASSWORD)) return next();
  res.status(401).json({ ok: false, error: 'Нет доступа' });
}

// Простой ограничитель частоты запросов по IP для входа, регистрации и сброса пароля.
const attempts = new Map();
function rateLimit(name, max, windowMs) {
  return (req, res, next) => {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const key = name + ':' + ip;
    const now = Date.now();
    const rec = attempts.get(key);
    if (!rec || now > rec.reset) {
      attempts.set(key, { count: 1, reset: now + windowMs });
      if (attempts.size > 5000) for (const [k, v] of attempts) if (now > v.reset) attempts.delete(k);
      return next();
    }
    if (rec.count >= max) {
      res.set('Retry-After', String(Math.ceil((rec.reset - now) / 1000)));
      return res.status(429).json({ ok: false, error: 'Слишком много попыток. Попробуйте позже.' });
    }
    rec.count += 1;
    return next();
  };
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  const isSecure = req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
  if (isSecure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- public API ---------- */

app.get('/api/content', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ...readContent(), installer: readInstallerMeta(), downloadCount: readDownloadCount() });
});

app.post('/api/auth/register', rateLimit('register', 20, 10 * 60 * 1000), async (req, res) => {
  try {
    const account = await accounts.register(req.body || {});
    res.json({ ok: true, token: signToken(account.id), account });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

app.post('/api/auth/login', rateLimit('login', 20, 10 * 60 * 1000), async (req, res) => {
  try {
    const account = await accounts.login(req.body || {});
    res.json({ ok: true, token: signToken(account.id), account });
  } catch (e) {
    res.status(401).json({ ok: false, error: e.message || String(e) });
  }
});

app.get('/api/auth/me', async (req, res) => {
  try {
    const account = await currentAccount(req);
    if (!account) return res.status(401).json({ ok: false, error: 'Не выполнен вход' });
    res.json({ ok: true, account });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || String(e) });
  }
});

app.post('/api/auth/logout', (req, res) => res.json({ ok: true }));

app.post('/api/auth/forgot', rateLimit('forgot', 8, 10 * 60 * 1000), async (req, res) => {
  try {
    const r = await accounts.sendResetCode((req.body || {}).email);
    res.json({ ok: true, ...r });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

app.post('/api/auth/reset', rateLimit('reset', 15, 10 * 60 * 1000), async (req, res) => {
  try {
    await accounts.resetPassword(req.body || {});
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

app.get('/api/download', (req, res) => {
  const c = readContent();
  if (!c.downloadEnabled) return res.status(403).send('Скачивание лаунчера пока закрыто.');
  if (!fs.existsSync(INSTALLER_PATH)) return res.status(404).send('Установщик ещё не загружен.');
  incrementDownloadCount();
  const meta = readInstallerMeta();
  res.download(INSTALLER_PATH, meta.filename || 'EclipseLauncher-Setup.exe');
});

app.get('/api/update', (req, res) => {
  if (!fs.existsSync(INSTALLER_PATH)) return res.status(404).send('Установщик ещё не загружен.');
  incrementDownloadCount();
  const meta = readInstallerMeta();
  res.download(INSTALLER_PATH, meta.filename || 'EclipseLauncher-Setup.exe');
});

/* ---------- admin: login + content ---------- */

app.post('/api/admin/login', rateLimit('adminlogin', 10, 15 * 60 * 1000), (req, res) => {
  if (req.body && safeEqual(req.body.password, ADMIN_PASSWORD)) return res.json({ ok: true });
  res.status(401).json({ ok: false, error: 'Неверный пароль' });
});

app.get('/api/admin/content', checkAdmin, (req, res) => res.json(readContent()));

app.post('/api/admin/content', checkAdmin, (req, res) => {
  const cur = readContent();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const next = normalize({ ...cur, ...body });
  writeContent(next);
  res.json({ ok: true, content: next });
});

/* ---------- admin: accounts ---------- */

app.get('/api/admin/accounts', checkAdmin, async (req, res) => {
  try {
    res.json({ ok: true, accounts: await accounts.listAccounts() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message || String(e) });
  }
});

app.post('/api/admin/accounts/role', checkAdmin, async (req, res) => {
  try {
    const { id, role } = req.body || {};
    const account = await accounts.setRole(String(id || ''), role === 'admin' ? 'admin' : 'user');
    res.json({ ok: true, account });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

app.delete('/api/admin/accounts/:id', checkAdmin, async (req, res) => {
  try {
    await accounts.remove(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

/* ---------- admin: installer ---------- */

app.get('/api/admin/installer', checkAdmin, (req, res) => {
  res.json({ ok: true, installer: readInstallerMeta(), downloadEnabled: readContent().downloadEnabled, exists: fs.existsSync(INSTALLER_PATH) });
});

app.post('/api/admin/installer', checkAdmin, express.raw({ type: '*/*', limit: '700mb' }), (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new Error('Файл не получен');
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
    let filename = 'EclipseLauncher-Setup.exe';
    try {
      const raw = decodeURIComponent(String(req.headers['x-filename'] || ''));
      filename = path.basename(raw).replace(/[^\w.\-() ]/g, '_').slice(0, 120) || filename;
    } catch {}
    const tmp = INSTALLER_PATH + '.upload.tmp';
    fs.writeFileSync(tmp, req.body);
    const hash = crypto.createHash('sha256').update(req.body).digest('hex');
    fs.renameSync(tmp, INSTALLER_PATH);
    const meta = { filename, size: req.body.length, sha256: hash, updatedAt: new Date().toISOString() };
    writeInstallerMeta(meta);
    res.json({ ok: true, installer: meta });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || String(e) });
  }
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'Файл слишком большой' });
  res.status(500).json({ ok: false, error: (err && err.message) || 'Ошибка сервера' });
});

function loadTlsOptions() {
  let key = process.env.ECL_HTTPS_KEY || '';
  let cert = process.env.ECL_HTTPS_CERT || '';
  const keyFile = process.env.ECL_HTTPS_KEY_FILE;
  const certFile = process.env.ECL_HTTPS_CERT_FILE;
  if (keyFile) { try { key = fs.readFileSync(keyFile, 'utf8'); } catch {} }
  if (certFile) { try { cert = fs.readFileSync(certFile, 'utf8'); } catch {} }
  if (!key) { try { key = fs.readFileSync(path.join(DATA_DIR, 'https', 'key.pem'), 'utf8'); } catch {} }
  if (!cert) { try { cert = fs.readFileSync(path.join(DATA_DIR, 'https', 'cert.pem'), 'utf8'); } catch {} }
  if (key && cert) return { key, cert };
  return null;
}

async function startServer() {
  try { await db.ensureTables(); } catch {}
  try { await accounts.ensureAdmin(); } catch {}
  const tlsOpts = loadTlsOptions();
  if (tlsOpts) {
    const https = require('https');
    https.createServer(tlsOpts, app).listen(PORT, () => {
      console.log('Eclipse site (HTTPS) on port ' + PORT);
    });
  } else {
    app.listen(PORT, () => {
      console.log('Eclipse site (HTTP) on port ' + PORT);
    });
  }
}
startServer();
