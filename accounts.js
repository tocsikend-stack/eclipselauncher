const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const mail = require('./mail');

// Account store. Uses the same Neon table/key as the launcher ("accounts"),
// so accounts created on the site work in the launcher. Falls back to a local
// JSON file when the cloud database is not configured.

const DATA_DIR = path.join(__dirname, 'data');
const FALLBACK_FILE = path.join(DATA_DIR, 'accounts.json');
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomChars(n) {
  const bytes = crypto.randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32).toString('hex');
  return s + ':' + hash;
}

function checkPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const a = Buffer.from(hashPassword(password, parts[0]).split(':')[1], 'hex');
  const b = Buffer.from(parts[1], 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function uniq(arr) {
  const seen = new Set();
  return arr.filter((x) => !x || !x.id ? true : (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

function readLocal() {
  try {
    const d = JSON.parse(fs.readFileSync(FALLBACK_FILE, 'utf8'));
    if (d && Array.isArray(d.accounts)) {
      if (!d.keys || typeof d.keys !== 'object') d.keys = {};
      return d;
    }
  } catch {}
  return null;
}

function writeLocal(data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FALLBACK_FILE, JSON.stringify(data, null, 2));
  } catch {}
}

async function loadAccounts() {
  let cloud = null;
  try { cloud = await db.loadJson('accounts'); } catch {}
  const local = readLocal();
  if (cloud && Array.isArray(cloud.accounts)) {
    const out = { accounts: cloud.accounts.slice(), keys: (cloud.keys && typeof cloud.keys === 'object') ? cloud.keys : {}, createdAt: cloud.createdAt || new Date().toISOString() };
    // Keep local-only accounts (e.g. built-in admin) if the cloud copy is behind.
    if (local) {
      for (const a of local.accounts) {
        if (a && a.email && !out.accounts.some((x) => x.email && x.email.toLowerCase() === a.email.toLowerCase())) out.accounts.push(a);
      }
    }
    return out;
  }
  return local || { accounts: [], keys: {}, createdAt: new Date().toISOString() };
}

async function saveAccounts(data) {
  writeLocal(data);
  try { await db.saveJson('accounts', data); } catch {}
  return data;
}

function normEmail(e) { return String(e || '').trim().toLowerCase(); }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120; }
function validPassword(p) { return typeof p === 'string' && p.length >= 6 && p.length <= 100; }
function validNick(n) { return /^[A-Za-z0-9_]{3,16}$/.test(n); }

function newUserId(data) {
  for (let i = 0; i < 100; i++) {
    const id = 'ECL-' + randomChars(4) + '-' + randomChars(4);
    if (!data.accounts.some((a) => a.id === id)) return id;
  }
  return 'ECL-' + Date.now().toString(36).toUpperCase();
}

function subState(acc) {
  if (!acc) return { active: false, lifetime: false, until: null, daysLeft: 0 };
  if (acc.role === 'admin' || acc.subUntil === 'lifetime') return { active: true, lifetime: true, until: 'lifetime', daysLeft: null };
  const t = Date.parse(acc.subUntil || '');
  if (!Number.isFinite(t) || t <= Date.now()) return { active: false, lifetime: false, until: acc.subUntil || null, daysLeft: 0 };
  return { active: true, lifetime: false, until: acc.subUntil, daysLeft: Math.ceil((t - Date.now()) / 86400000) };
}

function publicAccount(acc) {
  if (!acc) return null;
  return {
    id: acc.id,
    email: acc.email,
    nick: acc.nick,
    role: acc.role || 'user',
    isAdmin: acc.role === 'admin',
    createdAt: acc.createdAt || null,
    lastLogin: acc.lastLogin || null,
    sub: subState(acc),
  };
}

async function register({ email, password, password2, nick }) {
  const em = normEmail(email);
  const nk = String(nick || '').trim();
  if (!validEmail(em)) throw new Error('Введите правильную почту');
  if (!validPassword(password)) throw new Error('Пароль должен быть от 6 до 100 символов');
  if (password2 != null && password !== password2) throw new Error('Пароли не совпадают');
  if (!validNick(nk)) throw new Error('Ник: 3–16 латинских букв, цифр или _');
  const data = await loadAccounts();
  if (data.accounts.some((a) => a.email && a.email.toLowerCase() === em)) throw new Error('Аккаунт с такой почтой уже есть');
  if (data.accounts.some((a) => a.nick && a.nick.toLowerCase() === nk.toLowerCase())) throw new Error('Этот ник уже занят');
  const acc = {
    id: newUserId(data),
    email: em,
    nick: nk,
    pass: hashPassword(password),
    role: 'user',
    subUntil: 'lifetime',
    key: null,
    createdAt: new Date().toISOString(),
    lastLogin: new Date().toISOString(),
  };
  data.accounts.push(acc);
  await saveAccounts(data);
  return publicAccount(acc);
}

async function login({ email, password }) {
  const em = normEmail(email);
  const data = await loadAccounts();
  const acc = data.accounts.find((a) => a.email && a.email.toLowerCase() === em);
  if (!acc || !checkPassword(password, acc.pass)) throw new Error('Неверная почта или пароль');
  acc.lastLogin = new Date().toISOString();
  await saveAccounts(data);
  return publicAccount(acc);
}

async function getById(id) {
  const data = await loadAccounts();
  const acc = data.accounts.find((a) => a.id === id);
  return publicAccount(acc);
}

async function listAccounts() {
  const data = await loadAccounts();
  return data.accounts.map(publicAccount).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function setRole(id, role) {
  const data = await loadAccounts();
  const acc = data.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('Аккаунт не найден');
  if (acc.email === 'tocsikend@gmail.com' && role !== 'admin') throw new Error('Главного администратора нельзя снять');
  acc.role = role === 'admin' ? 'admin' : 'user';
  await saveAccounts(data);
  return publicAccount(acc);
}

const resetCodes = new Map(); // email -> { code, sentAt, expiresAt, tries }

// Коды сброса хранятся в базе (ключ reset_codes), чтобы перезапуск сайта их не терял.
async function loadResetCodes() {
  try {
    const cloud = await db.loadJson('reset_codes');
    if (cloud && typeof cloud === 'object') {
      for (const [k, v] of Object.entries(cloud)) {
        if (!resetCodes.has(k) && v && Number(v.expiresAt) > Date.now()) resetCodes.set(k, v);
      }
    }
  } catch {}
  for (const [k, v] of resetCodes) if (Date.now() > v.expiresAt) resetCodes.delete(k);
}

async function saveResetCodes() {
  for (const [k, v] of resetCodes) if (Date.now() > v.expiresAt) resetCodes.delete(k);
  const out = {};
  for (const [k, v] of resetCodes) out[k] = v;
  try { await db.saveJson('reset_codes', out); } catch {}
}

function genCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

async function sendResetCode(rawEmail) {
  const em = normEmail(rawEmail);
  if (!validEmail(em)) throw new Error('Введите правильную почту');
  const data = await loadAccounts();
  // Не показываем, есть ли такой аккаунт: ответ всегда одинаковый.
  if (!data.accounts.some((a) => a.email && a.email.toLowerCase() === em)) return { sent: true, expiresIn: 600 };
  await loadResetCodes();
  const prev = resetCodes.get(em);
  if (prev && Date.now() - prev.sentAt < 30000) {
    const left = Math.ceil((30000 - (Date.now() - prev.sentAt)) / 1000);
    throw new Error('Код уже отправлен. Повторить можно через ' + left + ' с');
  }
  const code = genCode();
  await mail.sendMail({
    to: em,
    subject: 'EclipseLauncher — сброс пароля',
    text: 'Здравствуйте!\n\nКод для сброса пароля EclipseLauncher: ' + code + '\n\nКод действует 10 минут. Если вы не запрашивали сброс, проигнорируйте письмо.',
    html: '<div style="background:#140d24;padding:28px;font-family:Segoe UI,Arial,sans-serif;color:#ffffff;border-radius:18px">'
      + '<div style="font-size:13px;letter-spacing:2px;color:#b79cff;text-transform:uppercase">EclipseLauncher</div>'
      + '<h2 style="margin:10px 0 6px">Сброс пароля</h2>'
      + '<p style="margin:0 0 18px;color:#c9b8f5">Введите этот код на сайте, чтобы задать новый пароль:</p>'
      + '<div style="display:inline-block;font-size:34px;font-weight:800;letter-spacing:10px;padding:14px 22px;border-radius:14px;background:linear-gradient(135deg,#9a6bff,#22d3ee);color:#120c20">' + code + '</div>'
      + '<p style="margin:18px 0 0;color:#9a8fbd;font-size:13px">Код действует 10 минут. Если вы не запрашивали сброс, проигнорируйте письмо.</p>'
      + '</div>',
  });
  resetCodes.set(em, { code, sentAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000, tries: 0 });
  await saveResetCodes();
  return { sent: true, expiresIn: 600 };
}

async function resetPassword({ email, code, password, password2 }) {
  const em = normEmail(email);
  if (!validEmail(em)) throw new Error('Введите правильную почту');
  if (!validPassword(password)) throw new Error('Пароль должен быть от 6 до 100 символов');
  if (password2 != null && password !== password2) throw new Error('Пароли не совпадают');
  await loadResetCodes();
  const rec = resetCodes.get(em);
  if (!rec) throw new Error('Сначала получите код на почту');
  if (Date.now() > rec.expiresAt) { resetCodes.delete(em); await saveResetCodes(); throw new Error('Код устарел. Получите новый'); }
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c) || c !== rec.code) {
    rec.tries += 1;
    if (rec.tries >= 5) resetCodes.delete(em);
    await saveResetCodes();
    throw new Error('Неверный код из письма');
  }
  const data = await loadAccounts();
  const acc = data.accounts.find((a) => a.email && a.email.toLowerCase() === em);
  if (!acc) throw new Error('Аккаунт не найден');
  acc.pass = hashPassword(password);
  await saveAccounts(data);
  resetCodes.delete(em);
  await saveResetCodes();
  return true;
}

// Встроенный администратор: тот же аккаунт, что и в лаунчере.
// Пароль берётся из ADMIN_ACCOUNT_PASSWORD. В коде пароля нет.
async function ensureAdmin() {
  const admin = { email: 'tocsikend@gmail.com', nick: 'TocsikEND', id: 'ECL-ADMIN-0001' };
  const envPass = process.env.ADMIN_ACCOUNT_PASSWORD || '';
  const data = await loadAccounts();
  const existing = data.accounts.find((a) => a.email && (a.email.toLowerCase() === admin.email.toLowerCase() || a.email.toLowerCase() === 'admin@eclipsetocs.ru' || a.id === admin.id));
  if (existing) {
    let changed = false;
    if (existing.email !== admin.email) { existing.email = admin.email; changed = true; }
    if (existing.role !== 'admin') { existing.role = 'admin'; changed = true; }
    if (existing.subUntil !== 'lifetime') { existing.subUntil = 'lifetime'; changed = true; }
    if (envPass && !checkPassword(envPass, existing.pass)) { existing.pass = hashPassword(envPass); changed = true; }
    if (changed) await saveAccounts(data);
    return;
  }
  const password = envPass || crypto.randomBytes(18).toString('base64url');
  if (!envPass) console.warn('[Eclipse] Создан аккаунт tocsikend@gmail.com. Временный пароль: ' + password + ' — задайте ADMIN_ACCOUNT_PASSWORD и перезапустите сайт.');
  const acc = {
    id: data.accounts.some((a) => a.id === admin.id) ? newUserId(data) : admin.id,
    email: admin.email,
    nick: admin.nick,
    pass: hashPassword(password),
    role: 'admin',
    subUntil: 'lifetime',
    key: null,
    createdAt: new Date().toISOString(),
    lastLogin: null,
  };
  data.accounts.push(acc);
  await saveAccounts(data);
}

async function remove(id) {
  const data = await loadAccounts();
  const acc = data.accounts.find((a) => a.id === id);
  if (!acc) throw new Error('Аккаунт не найден');
  if (acc.email === 'tocsikend@gmail.com') throw new Error('Главного администратора нельзя удалить');
  data.accounts = data.accounts.filter((a) => a.id !== id);
  await saveAccounts(data);
  return true;
}

module.exports = { register, login, getById, listAccounts, setRole, remove, publicAccount, subState, sendResetCode, resetPassword, ensureAdmin };
