'use strict';
/*
 * ============================================================
 *  SMARS Control Hub — Railway server
 *
 *     Brauzer (sayt)  <--WSS-->  BU SERVER  <--WSS-->  SMARS robotlar (ESP32)
 *
 *  - Hər robot özü serverə qoşulur (çıxan bağlantı) — router/port lazım deyil.
 *  - Bir neçə robot eyni anda qoşula bilər; hər birinin öz ID-si var.
 *  - Robotlar siyahısı HAMIYA açıqdır (nickname, sensorlar, vəziyyət).
 *  - Robotu İDARƏ ETMƏK üçün həmin robotun parolu lazımdır. Parol ESP32-nin öz kodundadır:
 *    server onu robota göndərir (R|gid|/auth?pw=…), yoxlamanı robot edir; server parolu saxlamır.
 *    Uğurlu girişdən sonra brauzerə 12 saatlıq sessiya tokeni verilir.
 *  - Robot qoşulanda hansı sensor/modullarının olduğunu (caps) göndərir; sensoru olmayan
 *    rejimlər saytda görünmür və serverdə də bloklanır.
 *
 *  Mühit dəyişənləri (Railway → Variables):
 *    ROBOT_KEY    robotların gizli açarı (min. 12 simvol) — ESP32 kodundakı ilə eyni
 *    UI_PASSWORD  (istəyə bağlı) ADMIN parolu, min. 6 simvol — bütün robotların kilidini açır
 *    DATA_DIR     (istəyə bağlı) profil faylının qovluğu. Railway Volume-u bura bağla, məs. /data
 *    PORT         Railway özü verir
 * ============================================================
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

// ---------------------------------------------------------------- config
const PORT = parseInt(process.env.PORT, 10) || 3000;
const ROBOT_KEY = (process.env.ROBOT_KEY || '').trim();
const UI_PASSWORD = (process.env.UI_PASSWORD || '').trim();
const CONFIGURED = ROBOT_KEY.length >= 12;
const ADMIN_PW = UI_PASSWORD.length >= 6 ? UI_PASSWORD : '';      // boşdursa admin parolu yoxdur
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PROFILE_FILE = path.join(DATA_DIR, 'profiles.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// UI-ın robota göndərə biləcəyi yollar (robot tərəfdə də ayrıca yoxlanılır)
const ROUTES = new Set(['/tank', '/mode', '/servo', '/laser', '/status', '/settings', '/set', '/reset']);

// Robotun sürüş modları (firmware-dəki nömrələrlə eyni). 0 = əl idarəsi, həmişə açıqdır.
const MODES = [
  { id: 0, key: 'manual', name: 'Əl idarəsi' },
  { id: 1, key: 'obstacle', name: 'Maneədən qaçma' },
  { id: 2, key: 'line', name: 'Line following' },
  { id: 3, key: 'arena', name: 'Arena (kub çıxar)' },
  { id: 4, key: 'dock', name: 'Şarja qayıt' },        // şarj stansiyası (smars-charger/firmware/smars_dock.h)
];
const MODULES = ['ir', 'distance', 'servo', 'laser', 'esp', 'settings', 'battery'];

const REQ_TIMEOUT_MS = 5000;
const MAX_PENDING = 256;
const MAX_PENDING_PER_ROBOT = 48;
const MAX_UI_CLIENTS = 200;
const MAX_UI_PER_IP = 12;
const TOKEN_TTL_MS = 12 * 3600 * 1000;   // robot sessiyası (parol yenidən soruşulmur)
const MAX_TOKENS = 5000;
const MAX_ROBOTS = 64;
const MAX_PROFILES = 200;
const HEARTBEAT_MS = 15000;
const POLL_MS = 4000;              // server özü hər robotdan /status soruşur (siyahı üçün)
const LIST_THROTTLE_MS = 1500;
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_MAX_FAILS = 5;
const RATE_PER_SEC = 40;
const RATE_BURST = 60;
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const LEGACY_ID = 'smars-1';       // ID göndərməyən köhnə firmware üçün
const HW_RE = /^[0-9a-f]{12}$/;    // robotun aparat kimliyi (ESP32 MAC, 12 hex)
const PROBE_MS = 2500;
// diaqnostika: server instansiyası (Railway-də bir neçə replika olarsa hər biri fərqli göstərir) və bağlantı tarixçəsi
const BOOT = Date.now();
const INSTANCE = String(process.env.RAILWAY_REPLICA_ID || crypto.randomBytes(3).toString('hex')).slice(0, 12);
const connLog = new Map();         // robot id → [{ t, on, why }]
function logConn(id, on, why) {
  if (!id) return;
  const a = connLog.get(id) || [];
  a.push({ t: Date.now(), on, why });
  while (a.length > 40) a.shift();
  connLog.delete(id); connLog.set(id, a);
  while (connLog.size > 300) connLog.delete(connLog.keys().next().value);
}
function connInfo(id) {
  const a = connLog.get(id) || [];
  const cut = Date.now() - 10 * 60 * 1000;
  const last = [...a].reverse().find((e) => !e.on);
  return { drops10: a.filter((e) => !e.on && e.t > cut).length, lastDrop: last ? { t: last.t, why: last.why } : null };
}
function closeWhy(code, ws) {
  if (ws && ws.termWhy) return ws.termWhy;
  if (code === 4000) return 'eyni ID-li yeni bağlantı onu əvəz etdi';
  if (code === 4009) return 'ID üçün yer qalmayıb';
  if (code === 1000 || code === 1001) return 'robot bağlantını özü bağladı';
  if (code === 1006) return 'bağlantı qəfil qırıldı (Wi-Fi / internet / robot yenidən başladı)';
  return 'bağlantı bağlandı (kod ' + code + ')';
}             // hw-siz robotda: köhnə bağlantı canlıdırmı? (ping → pong gözlə)

if (!CONFIGURED) {
  console.error('!!! ROBOT_KEY (min 12 simvol) dəyişəni təyin olunmayıb.');
  console.error('!!! Railway → servis → Variables bölməsində əlavə et. Sayt açılır, amma robotlar qoşula bilmir.');
}
if (UI_PASSWORD && !ADMIN_PW) console.error('!!! UI_PASSWORD 6 simvoldan qısadır — admin parolu söndürüldü.');

// ---------------------------------------------------------------- helpers
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const cleanText = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) {
    const parts = String(xf).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || '?';
}

function makeLimiter() {
  const m = new Map();
  return {
    wait(ip) {
      const f = m.get(ip);
      if (!f) return 0;
      const age = Date.now() - f.first;
      if (age > AUTH_WINDOW_MS) { m.delete(ip); return 0; }
      return f.n >= AUTH_MAX_FAILS ? Math.ceil((AUTH_WINDOW_MS - age) / 1000) : 0;
    },
    fail(ip) {
      const f = m.get(ip);
      if (!f || Date.now() - f.first > AUTH_WINDOW_MS) m.set(ip, { n: 1, first: Date.now() });
      else f.n++;
    },
    ok(ip) { m.delete(ip); },
    sweep() {
      const now = Date.now();
      for (const [ip, f] of m) if (now - f.first > AUTH_WINDOW_MS) m.delete(ip);
    },
  };
}
const unlockLimiter = makeLimiter();
const robotLimiter = makeLimiter();
setInterval(() => { unlockLimiter.sweep(); robotLimiter.sweep(); sweepTokens(); }, 60000).unref();

// ---------------------------------------------------------------- robot sessiya tokenləri
// token → { r: robot id, exp, tag }  tag: robotun parol barmaq izi (pwtag) və ya 'admin'.
// Robotun parolu dəyişəndə (pwtag fərqli olur) köhnə tokenlər etibarsız olur.
const unlockTokens = new Map();
function issueToken(rid, tag) {
  while (unlockTokens.size >= MAX_TOKENS) unlockTokens.delete(unlockTokens.keys().next().value);
  const tok = crypto.randomBytes(18).toString('base64url');
  unlockTokens.set(tok, { r: rid, exp: Date.now() + TOKEN_TTL_MS, tag: tag || null });
  return tok;
}
function tokenGet(tok, rid) {
  const t = unlockTokens.get(tok);
  if (!t || t.r !== rid) return null;
  if (t.exp < Date.now()) { unlockTokens.delete(tok); return null; }
  const r = robots.get(rid);
  if (t.tag !== 'admin' && r && r.pwtag && t.tag && t.tag !== r.pwtag) { unlockTokens.delete(tok); return null; }
  return t;
}
function sweepTokens() {
  const now = Date.now();
  for (const [k, t] of unlockTokens) if (t.exp < now) unlockTokens.delete(k);
}

// ---------------------------------------------------------------- robotun sensorları / modulları (caps)
// Robot hello (və /status) mesajında göndərir: {"ir":3,"us":true,"shovel":true,"servo":true,"laser":false,"battery":false,"dock":false}
function sanitizeCaps(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const ir = Math.max(0, Math.min(8, parseInt(x.ir, 10) || 0));
  return { ir, us: !!x.us, shovel: !!x.shovel, servo: !!x.servo, laser: !!x.laser, battery: !!x.battery, dock: !!x.dock };
}
// rejim üçün lazım olan sensorlar. caps yoxdursa (köhnə firmware) hamısına icazə verilir
function capsAllowMode(caps, m) {
  if (!caps) return true;
  const def = MODES.find((x) => x.id === m);
  if (!def) return false;
  switch (def.key) {
    case 'obstacle': return caps.us;
    case 'line': return caps.ir > 0;
    case 'arena': return caps.ir > 0 && caps.us;
    case 'dock': return caps.ir > 0 && caps.dock;
    default: return true;
  }
}

function sendJ(ws, obj) {
  if (!ws || ws.readyState !== 1) return;
  try { ws.send(JSON.stringify(obj)); } catch (_) { /* bağlantı bağlanıb */ }
}

// ---------------------------------------------------------------- profiles (fərdiləşdirmə)
function defaultProfile() {
  return {
    name: '',
    color: '#00e5ff',
    modes: { obstacle: true, line: true, arena: true, dock: true },
    modules: { ir: true, distance: true, servo: true, laser: true, esp: true, settings: true, battery: true },
    hiddenGroups: [],
    updated: 0,
  };
}

function normalizeProfile(input, base) {
  const p = base ? JSON.parse(JSON.stringify(base)) : defaultProfile();
  if (!input || typeof input !== 'object') return p;
  if (input.name !== undefined) p.name = cleanText(input.name, 40);
  if (typeof input.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.color)) p.color = input.color.toLowerCase();
  if (input.modes && typeof input.modes === 'object') {
    for (const m of MODES) if (m.id !== 0 && typeof input.modes[m.key] === 'boolean') p.modes[m.key] = input.modes[m.key];
  }
  if (input.modules && typeof input.modules === 'object') {
    for (const k of MODULES) if (typeof input.modules[k] === 'boolean') p.modules[k] = input.modules[k];
  }
  if (Array.isArray(input.hiddenGroups)) {
    p.hiddenGroups = [...new Set(input.hiddenGroups.map(String).filter((g) => /^[A-Za-z0-9_]{1,16}$/.test(g)))].slice(0, 32);
  }
  return p;
}

let profiles = {};
try {
  const raw = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8'));
  for (const [id, pr] of Object.entries(raw || {})) {
    if (ID_RE.test(id)) {
      profiles[id] = {
        ...normalizeProfile(pr), updated: Number(pr.updated) || 0, lastSeen: Number(pr.lastSeen) || null,
        nick: cleanText(pr.nick, 40), caps: sanitizeCaps(pr.caps),
      };
    }
  }
  console.log(`Profillər yükləndi: ${Object.keys(profiles).length} (${PROFILE_FILE})`);
} catch (e) {
  if (e.code !== 'ENOENT') console.error('profiles.json oxunmadı:', e.message);
}

let saveT = null;
function saveProfiles() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = PROFILE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(profiles, null, 2));
      fs.renameSync(tmp, PROFILE_FILE);
    } catch (e) {
      console.error('profiles.json yazılmadı:', e.message);
    }
  }, 400);
}

const profileOf = (id) => profiles[id] || defaultProfile();
const modeAllowed = (prof, m) => {
  const def = MODES.find((x) => x.id === m);
  if (!def) return false;
  return def.id === 0 || prof.modes[def.key] !== false;
};

// ---------------------------------------------------------------- HTTP
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; connect-src 'self' ws: wss:; " +
    "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.bin', '.txt']);
const gzCache = new Map();          // fayl + mtime -> gzip buffer (statik fayllar dəyişmir)

function sendFile(req, res, file, status = 200) {
  fs.stat(file, (serr, stat) => {
    if (serr || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS });
      return res.end('Not found');
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS });
        return res.end('Not found');
      }
      const ext = path.extname(file).toLowerCase();
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
        ...SEC_HEADERS,
      };
      let body = buf;
      if (COMPRESSIBLE.has(ext) && buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
        const key = file + ':' + stat.mtimeMs;
        body = gzCache.get(key);
        if (!body) { body = zlib.gzipSync(buf, { level: 9 }); gzCache.set(key, body); }
        headers['Content-Encoding'] = 'gzip';
        headers['Vary'] = 'Accept-Encoding';
      }
      headers['Content-Length'] = body.length;
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  });
}

function sendJson(res, obj, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC_HEADERS });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch (_) { url = '/'; }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', ...SEC_HEADERS });
    return res.end();
  }

  if (url === '/healthz') return sendJson(res, { ok: true, configured: CONFIGURED, instance: INSTANCE, uptime: Math.round((Date.now() - BOOT) / 1000) });
  if (url === '/api/public') {
    return sendJson(res, {
      configured: CONFIGURED, admin: !!ADMIN_PW, online: robots.size,
      known: new Set([...robots.keys(), ...Object.keys(profiles)]).size,
    });
  }

  // statik fayllar (uzantılı yollar)
  if (path.extname(url)) {
    const file = path.normalize(path.join(PUBLIC_DIR, url));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, SEC_HEADERS);
      return res.end();
    }
    return sendFile(req, res, file);
  }

  // SPA səhifələri: /, /robots, /robot/<id>, /about, /guide ... hamısı index.html
  if (url.startsWith('/ws/') || url.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SEC_HEADERS });
    return res.end('Not found');
  }
  return sendFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
});

// ---------------------------------------------------------------- WebSocket state
const wssUI = new WebSocketServer({ noServer: true, maxPayload: 8192 });
const wssRobot = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

const robots = new Map();         // id -> robot
const uiClients = new Set();      // { ws, ip, tokens, last, watch, unlocked: Map(robotId → tag) }
const pending = new Map();        // gid -> { c, id, robot, p, q, timer, t0 }
let gidCounter = 0;

function rejectUpgrade(socket, code, text) {
  try {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch (_) { /* ignore */ }
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  const [rawPath, rawQs] = (req.url || '').split('?');
  const ip = clientIp(req);

  if (rawPath === '/ws/robot') {
    if (!CONFIGURED) return rejectUpgrade(socket, 503, 'Service Unavailable');
    if (robotLimiter.wait(ip)) return rejectUpgrade(socket, 429, 'Too Many Requests');
    const m = /^Bearer\s+(.+)$/i.exec(req.headers['authorization'] || '');
    if (!m || !safeEqual(m[1].trim(), ROBOT_KEY)) {
      robotLimiter.fail(ip);
      console.log(`[robot] RED: yanlış açar (${ip})`);
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }
    robotLimiter.ok(ip);
    const qs = new URLSearchParams(rawQs || '');
    return wssRobot.handleUpgrade(req, socket, head, (ws) => onRobot(ws, ip, qs.get('id'), qs.get('name'), qs.get('hw')));
  }

  if (rawPath === '/ws/ui') {
    if (uiClients.size >= MAX_UI_CLIENTS) return rejectUpgrade(socket, 503, 'Service Unavailable');
    let perIp = 0;
    for (const c of uiClients) if (c.ip === ip) perIp++;
    if (perIp >= MAX_UI_PER_IP) return rejectUpgrade(socket, 429, 'Too Many Requests');
    return wssUI.handleUpgrade(req, socket, head, (ws) => onUI(ws, ip));
  }

  return rejectUpgrade(socket, 404, 'Not Found');
});

// ---------------------------------------------------------------- robot list
function viewersOf(id) {
  let n = 0;
  for (const c of uiClients) if (c.watch === id) n++;
  return n;
}

function robotList() {
  const ids = new Set([...robots.keys(), ...Object.keys(profiles)]);
  const dupIds = new Set([...robots.values()].map((r) => r.dupOf).filter(Boolean));
  const out = [];
  for (const id of ids) {
    const r = robots.get(id);
    const prof = profileOf(id);
    const nick = (r && r.name) || prof.nick || '';
    out.push({
      id,
      on: !!r,
      name: prof.name || nick || id,          // saytda göstərilən ad: fərdi ad > robotun nickname-i > ID
      nick,                                    // robotun öz kodundakı ad (ROBOT_NICK)
      fw: r ? r.fw : null,
      since: r ? r.since : null,
      lastSeen: r ? Date.now() : (prof.lastSeen || null),
      rtt: r ? r.rtt : null,
      last: r ? r.last : null,
      caps: (r && r.caps) || prof.caps || null,
      lock: r ? r.lock !== false : true,       // idarə üçün parol lazımdır
      dup: (r && r.dupOf) || null,             // bu robot başqa robotun ID-si ilə qoşulmaq istəyib
      dupWarn: dupIds.has(id),                 // başqa robot da bu robotun ID-si ilə qoşulmaq istəyib
      hw: r ? r.hw : null,
      conn: connInfo(id),                      // son 10 dəqiqədə qopmalar və son qopmanın səbəbi
      viewers: viewersOf(id),
      profile: {
        name: prof.name, color: prof.color, modes: prof.modes, modules: prof.modules,
        hiddenGroups: prof.hiddenGroups, updated: prof.updated,
      },
    });
  }
  out.sort((a, b) => (b.on - a.on) || a.name.localeCompare(b.name));
  return out;
}

let listT = null;
let listLast = 0;
function broadcastList(now) {
  const run = () => {
    listT = null;
    listLast = Date.now();
    const msg = { t: 'robots', list: robotList(), modes: MODES };
    for (const c of uiClients) sendJ(c.ws, msg);
  };
  if (now) { clearTimeout(listT); return run(); }
  if (listT) return;
  listT = setTimeout(run, Math.max(0, LIST_THROTTLE_MS - (Date.now() - listLast)));
}

// ---------------------------------------------------------------- robot side
function failPending(code, text, filter) {
  for (const [gid, p] of pending) {
    if (!filter(p)) continue;
    clearTimeout(p.timer);
    pending.delete(gid);
    if (p.cb) { try { p.cb(code || 503, text); } catch (e) { console.error(e); } continue; }
    if (p.c && code) sendJ(p.c.ws, { t: 'res', id: p.id, r: p.robot.id, c: code, d: text });
  }
}

// cb verilərsə cavab UI-a yox, server daxilində cb(code, data)-ya gedir (məs. /auth)
function sendToRobot(robot, p, qs, c, id, cb) {
  let n = 0;
  for (const x of pending.values()) if (x.robot === robot) n++;
  if (pending.size >= MAX_PENDING || n >= MAX_PENDING_PER_ROBOT) return false;
  gidCounter = (gidCounter % 2000000000) + 1;
  const gid = gidCounter;
  const timer = setTimeout(() => {
    const x = pending.get(gid);
    if (!x) return;
    pending.delete(gid);
    if (x.cb) { try { x.cb(504, 'timeout'); } catch (e) { console.error(e); } return; }
    if (x.c) sendJ(x.c.ws, { t: 'res', id: x.id, r: robot.id, c: 504, d: 'timeout' });
    if (!x.c && x.p === '/status') robot.pollBusy = false;
  }, REQ_TIMEOUT_MS);
  pending.set(gid, { c, id, robot, p, qs, timer, t0: Date.now(), cb: cb || null });
  try {
    robot.ws.send(`R|${gid}|${p}${qs ? '?' + qs : ''}`);
  } catch (_) {
    clearTimeout(timer);
    pending.delete(gid);
    return false;
  }
  return true;
}

function setCaps(robot, caps) {
  if (!caps) return false;
  const changed = JSON.stringify(caps) !== JSON.stringify(robot.caps);
  robot.caps = caps;
  const prof = profiles[robot.id];
  if (prof && JSON.stringify(prof.caps) !== JSON.stringify(caps)) { prof.caps = caps; saveProfiles(); }
  return changed;
}

function parseBody(d) {
  if (d && typeof d === 'object') return d;
  if (typeof d !== 'string') return null;
  try { return JSON.parse(d); } catch (_) { return null; }
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
// ESP32 sağlamlığı: t = çipin temperaturu °C, v = gərginlik (bölücü varsa), rst = son başlama səbəbi,
// bo = son başlama gərginlik düşməsindən (brownout), bod = brownout sayı, up = işləmə müddəti (san)
function sanitizeEsp(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  return {
    t: num(e.t) && e.t > -50 && e.t < 200 ? Math.round(e.t * 10) / 10 : null,
    v: num(e.v) && e.v >= 0 && e.v < 60 ? Math.round(e.v * 100) / 100 : null,
    rst: typeof e.rst === 'string' ? cleanText(e.rst, 40) : null,
    bo: e.bo === 1 || e.bo === true,
    bod: num(e.bod) ? Math.max(0, Math.min(1e6, Math.round(e.bod))) : 0,
    up: num(e.up) ? Math.max(0, Math.round(e.up)) : null,
  };
}
function absorbStatus(robot, d) {
  const s = parseBody(d);
  if (!s) return;
  const prevChg = robot.last ? robot.last.chg : undefined;
  const modeChanged = Number.isInteger(s.mode) && (!robot.last || robot.last.mode !== s.mode);
  robot.last = {
    mode: Number.isInteger(s.mode) ? s.mode : (robot.last ? robot.last.mode : null),
    status: typeof s.status === 'string' ? s.status.slice(0, 40) : null,
    dist: typeof s.dist === 'number' ? s.dist : null,
    rssi: typeof s.rssi === 'number' ? s.rssi : null,
    tankDir: typeof s.tankDir === 'string' ? s.tankDir.slice(0, 12) : null,
    // batareya / şarj (firmware göndərirsə): bat 0–100 %, vbat V, chg 0/1, dock = dok vəziyyəti mətni
    bat: num(s.bat) ? Math.max(0, Math.min(100, Math.round(s.bat))) : null,
    vbat: num(s.vbat) ? Math.round(s.vbat * 100) / 100 : null,
    chg: s.chg === undefined || s.chg === null ? null : (s.chg === true || s.chg === 1),
    dock: typeof s.dock === 'string' ? s.dock.slice(0, 40) : null,
    laser: s.laser === undefined || s.laser === null ? null : (s.laser === true || s.laser === 1),
    esp: sanitizeEsp(s.esp),
    at: Date.now(),
  };
  const capsChanged = setCaps(robot, sanitizeCaps(s.caps));
  const chgChanged = prevChg !== undefined && prevChg !== robot.last.chg;
  broadcastList(modeChanged || chgChanged || capsChanged);
}

// ---------------------------------------------------------------- eyni ID ilə iki robot
// Eyni ID ilə yeni bağlantı gələndə:
//   • eyni robotdur (hw eynidir, və ya hw yoxdur və köhnə bağlantı ping-ə cavab vermir) → köhnəni əvəz et;
//   • BAŞQA robotdur (hw fərqlidir, və ya köhnə bağlantı canlıdır) → köhnəni ATMA (əvvəllər iki robot
//     bir-birini növbə ilə atırdı), yenisini "<id>-<hw son 4>" (hw yoxdursa "<id>-2") kimi qeydə al
//     və saytda "ID təkrarlanır" xəbərdarlığı göstər.
function altId(id, hw) {
  const cands = [];
  if (hw) for (const n of [4, 6, 12]) cands.push(`${id.slice(0, 31 - n)}-${hw.slice(-n)}`);
  for (let k = 2; k < 100; k++) cands.push(`${id.slice(0, 29)}-${k}`);
  for (const c of cands) {
    if (!ID_RE.test(c)) continue;
    const o = robots.get(c);
    if (!o || (hw && o.hw === hw)) return c;
  }
  return null;
}
function probeAlive(r, cb) {
  const t0 = Date.now();
  try { r.ws.ping(); } catch (_) { cb(false); return; }
  setTimeout(() => cb(robots.get(r.id) === r && r.ws.readyState === 1 && (r.lastPong || 0) >= t0), PROBE_MS);
}
function claimId(me, id, done) {
  const old = robots.get(id);
  if (!old || old === me || old.replaced) return done(id, null);
  if (me.hw && old.hw) return me.hw === old.hw ? done(id, null) : done(altId(id, me.hw), id);
  if (me.hw && !old.hw) return done(altId(id, me.hw), id);       // köhnə firmware-li robot artıq bu ID-dədir
  probeAlive(old, (alive) => (alive ? done(altId(id, me.hw), id) : done(id, null)));
}
function claimAndRegister(me) {
  const seq = (me.claimSeq = (me.claimSeq || 0) + 1);
  claimId(me, me.wantId, (id, dupOf) => {
    if (me.closed || me.claimSeq !== seq) return;
    if (!id) { console.log(`[robot] RED: "${me.wantId}" ID-si üçün yer qalmayıb (${me.ip})`); try { me.ws.close(4009, 'duplicate id'); } catch (_) { /* */ } return; }
    const first = !me.id;
    me.dupOf = dupOf;
    registerRobot(me, id);
    if (dupOf) console.log(`[robot] ID TƏKRARI: "${dupOf}" başqa robotdadır → bu robot "${id}" kimi qeydə alındı (${me.ip}). ESP kodunda ROBOT_ID-ni dəyiş!`);
    if (first) {
      console.log(`[robot] qoşuldu: ${me.id} (${me.ip}${me.hw ? ', MAC ' + me.hw : ''})`);
      logConn(me.id, true, me.hw || '');
      setTimeout(() => pollRobot(me), 300);
    }
    broadcastList(true);
  });
}

function registerRobot(me, id) {
  const old = robots.get(id);
  if (old && old !== me) {
    try { old.ws.close(4000, 'replaced'); } catch (_) { /* ignore */ }
    failPending(503, 'robot reconnected', (p) => p.robot === old);
    old.replaced = true;
  }
  if (me.id && me.id !== id) {
    if (robots.get(me.id) === me) robots.delete(me.id);
    // müvəqqəti (avtomatik yaradılmış, toxunulmamış) profili sil
    const tmp = profiles[me.id];
    if (tmp && !tmp.updated && !robots.has(me.id)) { delete profiles[me.id]; saveProfiles(); }
  }
  me.id = id;
  robots.set(id, me);
  // robotu yadda saxla ki, oflayn olanda da siyahıda görünsün
  if (!profiles[id] && Object.keys(profiles).length < MAX_PROFILES) {
    profiles[id] = { ...defaultProfile(), lastSeen: Date.now() };
    saveProfiles();
  }
  const prof = profiles[id];
  if (prof && me.name && prof.nick !== me.name) { prof.nick = me.name; saveProfiles(); }
  if (prof && me.caps && JSON.stringify(prof.caps) !== JSON.stringify(me.caps)) { prof.caps = me.caps; saveProfiles(); }
}

function onRobot(ws, ip, qid, qname, qhw) {
  if (robots.size >= MAX_ROBOTS) { try { ws.close(4003, 'too many robots'); } catch (_) { /* */ } return; }
  const me = {
    id: null, ws, ip, since: Date.now(), fw: null,
    name: cleanText(qname, 40) || null, last: null, rtt: null, pollBusy: false, replaced: false,
    caps: null, lock: null, pwtag: null,       // lock: true = parol var, false = parolsuz, null = köhnə firmware
    hw: HW_RE.test(String(qhw || '').toLowerCase()) ? String(qhw).toLowerCase() : null,
    wantId: ID_RE.test(qid || '') ? qid : LEGACY_ID, dupOf: null, closed: false, lastPong: 0,
  };
  ws.isAlive = true;

  ws.on('pong', () => { ws.isAlive = true; me.lastPong = Date.now(); });
  ws.on('message', (data, isBinary) => {
    ws.isAlive = true;
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data.toString()); } catch (_) { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'res') {
      const p = pending.get(m.id);
      if (!p || p.robot !== me) return;
      clearTimeout(p.timer);
      pending.delete(m.id);
      if (p.cb) { try { p.cb(Number(m.c) || 500, m.d); } catch (e) { console.error(e); } return; }
      const ok = m.c >= 200 && m.c < 300;
      if (p.p === '/status') {
        me.rtt = Date.now() - p.t0;
        if (ok) absorbStatus(me, m.d);
        if (!p.c) me.pollBusy = false;
      }
      if (p.p === '/laser' && ok && (m.d === '1' || m.d === '0')) {
        me.last = { ...(me.last || {}), laser: m.d === '1', at: Date.now() }; broadcastList(true);
      }
      if (p.p === '/mode' && ok) {
        const mm = /(?:^|&)m=(\d+)/.exec(p.qs || '');
        if (mm) { me.last = { ...(me.last || {}), mode: Number(mm[1]), at: Date.now() }; broadcastList(true); }
      }
      if (p.c) sendJ(p.c.ws, { t: 'res', id: p.id, r: me.id, c: m.c, d: m.d });
    } else if (m.t === 'hello') {
      me.fw = typeof m.fw === 'string' ? m.fw.slice(0, 20) : null;
      if (m.name) me.name = cleanText(m.name, 40) || me.name;
      if (!me.hw && typeof m.hw === 'string' && HW_RE.test(m.hw.toLowerCase())) me.hw = m.hw.toLowerCase();
      // yalnız robotun İSTƏDİYİ ID dəyişəndə yenidən qeydiyyat (alternativ ID-də olan robot "hello"-da
      // öz ID-sini təkrar göndərir — bunu yenidən iddia kimi qəbul etsək, robotlar yenə bir-birini atar)
      if (typeof m.id === 'string' && ID_RE.test(m.id) && m.id !== me.wantId) {
        console.log(`[robot] ${me.id} → ${m.id} (hello)`);
        me.wantId = m.id;
        claimAndRegister(me);
      }
      me.lock = m.lock === true ? true : (m.lock === false ? false : null);
      me.pwtag = typeof m.pwtag === 'string' && /^[0-9a-f]{8,64}$/.test(m.pwtag) ? m.pwtag : null;
      setCaps(me, sanitizeCaps(m.caps));
      const prof = profiles[me.id];
      if (prof && me.name && prof.nick !== me.name) { prof.nick = me.name; saveProfiles(); }
      revokeStale(me);
      broadcastList(true);
    }
  });
  ws.on('close', (code) => {
    me.closed = true;
    const why = closeWhy(code, ws);
    if (me.id) logConn(me.id, false, why);
    if (robots.get(me.id) === me) {
      robots.delete(me.id);
      if (profiles[me.id]) { profiles[me.id].lastSeen = Date.now(); saveProfiles(); }
    }
    failPending(503, 'robot offline', (p) => p.robot === me);
    broadcastList(true);
    console.log(`[robot] qopdu: ${me.id} (${ip}) — ${why}`);
  });
  ws.on('error', () => {});

  claimAndRegister(me);
}

// robotun parolu dəyişibsə (pwtag fərqlidir) — açıq sessiyaları bağla
function revokeStale(robot) {
  for (const c of uiClients) {
    const tag = c.unlocked.get(robot.id);
    if (tag === undefined || tag === 'admin') continue;
    const stale = (robot.pwtag && tag && tag !== robot.pwtag) || (robot.lock === null);
    if (stale) {
      c.unlocked.delete(robot.id);
      sendJ(c.ws, { t: 'locked', r: robot.id, msg: 'Robotun parolu dəyişib — yenidən daxil ol.' });
    }
  }
}

function canControl(c, rid) {
  if (c.unlocked.has(rid)) return true;
  const r = robots.get(rid);
  return !!(r && r.lock === false);
}

function pollRobot(r) {
  if (r.pollBusy || robots.get(r.id) !== r) return;
  r.pollBusy = sendToRobot(r, '/status', '', null, null);
}
setInterval(() => { for (const r of robots.values()) pollRobot(r); }, POLL_MS).unref();

// ---------------------------------------------------------------- UI side
function onUI(ws, ip) {
  const c = { ws, ip, tokens: RATE_BURST, last: Date.now(), watch: null, unlocked: new Map(), unlockBusy: false };
  uiClients.add(c);
  ws.isAlive = true;
  // robot siyahısı hamıya açıqdır — giriş tələb olunmur
  sendJ(ws, { t: 'hello', configured: CONFIGURED, admin: !!ADMIN_PW, inst: INSTANCE, boot: BOOT, now: Date.now() });
  sendJ(ws, { t: 'robots', list: robotList(), modes: MODES });

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    ws.isAlive = true;
    if (isBinary) return;
    handleUI(c, data.toString());
  });
  ws.on('close', () => {
    uiClients.delete(c);
    failPending(0, '', (p) => p.c === c);
    if (c.watch) broadcastList(false);
  });
  ws.on('error', () => {});
}

function takeToken(c) {
  const now = Date.now();
  c.tokens = Math.min(RATE_BURST, c.tokens + ((now - c.last) / 1000) * RATE_PER_SEC);
  c.last = now;
  if (c.tokens < 1) return false;
  c.tokens -= 1;
  return true;
}

function handleUI(c, text) {
  let m;
  try { m = JSON.parse(text); } catch (_) { return; }
  if (!m || typeof m !== 'object') return;

  switch (m.t) {
    case 'req': return relayReq(c, m);
    case 'list': return sendJ(c.ws, { t: 'robots', list: robotList(), modes: MODES });
    case 'unlock': return unlockRobot(c, m);
    case 'lock': {
      if (typeof m.r !== 'string' || !ID_RE.test(m.r)) return;
      c.unlocked.delete(m.r);
      if (typeof m.token === 'string') { const t = unlockTokens.get(m.token); if (t && t.r === m.r) unlockTokens.delete(m.token); }
      return sendJ(c.ws, { t: 'locked', r: m.r });
    }
    case 'watch': {
      const id = typeof m.r === 'string' && ID_RE.test(m.r) ? m.r : null;
      if (c.watch !== id) { c.watch = id; broadcastList(false); }
      return;
    }
    case 'profile': return saveProfile(c, m);
    case 'forget': {
      if (typeof m.r !== 'string' || !ID_RE.test(m.r)) return;
      if (!canControl(c, m.r)) return sendJ(c.ws, { t: 'notice', level: 'error', msg: 'Bu robot kilidlidir — əvvəlcə parolla aç.' });
      if (robots.has(m.r)) return sendJ(c.ws, { t: 'notice', level: 'warn', msg: 'Onlayn robotu silmək olmaz.' });
      if (profiles[m.r]) { delete profiles[m.r]; saveProfiles(); broadcastList(true); }
      return;
    }
    default:
  }
}

// ---------------------------------------------------------------- robotun kilidini açmaq
// {t:'unlock', r, pw} — parolu robot özü yoxlayır;  {t:'unlock', r, token} — əvvəlki sessiya
function unlockRobot(c, m) {
  const rid = typeof m.r === 'string' && ID_RE.test(m.r) ? m.r : null;
  if (!rid) return;
  const reply = (ok, extra) => sendJ(c.ws, { t: 'unlock', r: rid, ok, ...extra });
  const grant = (tag) => {
    c.unlocked.set(rid, tag || null);
    reply(true, { token: issueToken(rid, tag), ttl: TOKEN_TTL_MS });
  };
  if (!takeToken(c)) return reply(false, { msg: 'Çox tez-tez cəhd.' });

  if (typeof m.token === 'string') {
    const t = m.token.length <= 64 ? tokenGet(m.token, rid) : null;
    if (!t) return reply(false, { stale: true, msg: 'Sessiyanın vaxtı bitib — parolu yenidən daxil et.' });
    c.unlocked.set(rid, t.tag);
    return reply(true, { token: m.token, ttl: Math.max(0, t.exp - Date.now()) });
  }

  if (typeof m.pw !== 'string' || !m.pw || m.pw.length > 64) return reply(false, { msg: 'Parolu daxil et (maks. 64 simvol).' });
  const wait = unlockLimiter.wait(c.ip);
  if (wait) return reply(false, { msg: `Çox səhv cəhd. ${wait} san sonra yenidən yoxla.` });

  if (ADMIN_PW && safeEqual(m.pw, ADMIN_PW)) {
    unlockLimiter.ok(c.ip);
    console.log(`[ui] admin girişi → ${rid} (${c.ip})`);
    return grant('admin');
  }
  const r = robots.get(rid);
  if (!r) return reply(false, { msg: 'Robot oflayndır — parolu robotun özü yoxlayır, qoşulmasını gözlə.' });
  if (r.lock === false) return grant(r.pwtag);
  if (r.lock !== true) {
    return reply(false, { msg: 'Bu robotun firmware-i parolu dəstəkləmir. Yeni firmware yüklə (və ya admin parolu ilə aç).' });
  }
  if (c.unlockBusy) return reply(false, { msg: 'Yoxlanılır…' });
  c.unlockBusy = true;
  const sent = sendToRobot(r, '/auth', 'pw=' + encodeURIComponent(m.pw), null, null, (code) => {
    c.unlockBusy = false;
    if (robots.get(rid) !== r) return reply(false, { msg: 'Robot yenidən qoşuldu — bir də cəhd et.' });
    if (code === 200) {
      unlockLimiter.ok(c.ip);
      console.log(`[ui] kilid açıldı → ${rid} (${c.ip})`);
      return grant(r.pwtag);
    }
    if (code === 403) {
      unlockLimiter.fail(c.ip);
      console.log(`[ui] RED: yanlış robot parolu → ${rid} (${c.ip})`);
      return reply(false, { msg: 'Parol yanlışdır.' });
    }
    if (code === 429) return reply(false, { msg: 'Robot çox səhv cəhdə görə müvəqqəti bloklanıb, bir az gözlə.' });
    if (code === 404) return reply(false, { msg: 'Robotun firmware-i parolu dəstəkləmir (/auth yoxdur).' });
    return reply(false, { msg: code === 504 ? 'Robot cavab vermədi.' : `Robot parolu yoxlaya bilmədi (${code}).` });
  });
  if (!sent) { c.unlockBusy = false; reply(false, { msg: 'Robot məşğuldur — bir də cəhd et.' }); }
}

function saveProfile(c, m) {
  if (typeof m.r !== 'string' || !ID_RE.test(m.r)) return;
  if (!canControl(c, m.r)) return sendJ(c.ws, { t: 'notice', level: 'error', msg: 'Bu robot kilidlidir — əvvəlcə parolla aç.' });
  if (!profiles[m.r] && Object.keys(profiles).length >= MAX_PROFILES) {
    return sendJ(c.ws, { t: 'notice', level: 'error', msg: 'Profil limiti dolub.' });
  }
  const prof = normalizeProfile(m.data, profileOf(m.r));
  prof.updated = Date.now();
  profiles[m.r] = prof;
  saveProfiles();
  sendJ(c.ws, { t: 'notice', level: 'ok', msg: 'Fərdiləşdirmə yadda saxlanıldı.', r: m.r });

  // robot hazırda söndürülmüş modda işləyirsə — əl idarəsinə qaytar (dayandır)
  const r = robots.get(m.r);
  if (r && r.last && Number.isInteger(r.last.mode) && !modeAllowed(prof, r.last.mode)) {
    sendToRobot(r, '/mode', 'm=0', null, null);
  }
  broadcastList(true);
}

function relayReq(c, m) {
  if (!Number.isSafeInteger(m.id)) return;
  const id = m.id;
  const rid = typeof m.r === 'string' && ID_RE.test(m.r) ? m.r : null;
  const reply = (code, d) => sendJ(c.ws, { t: 'res', id, r: rid, c: code, d });

  const p = typeof m.p === 'string' ? m.p : '';
  if (!ROUTES.has(p)) return reply(404, 'unknown');
  if (!rid) return reply(400, 'robot id');
  if (!canControl(c, rid)) return reply(401, 'kilidlidir — robotun parolu lazımdır');
  const robot = robots.get(rid);
  if (!robot) return reply(503, 'robot offline');
  if (!takeToken(c)) return reply(429, 'too many requests');

  let qs = '';
  const q = {};
  if (m.q !== undefined && m.q !== null) {
    if (typeof m.q !== 'object' || Array.isArray(m.q)) return reply(400, 'bad query');
    const ent = Object.entries(m.q);
    if (ent.length > 6) return reply(400, 'bad query');
    const parts = [];
    for (const [k, v] of ent) {
      const sv = String(v);
      if (!/^[A-Za-z0-9_]{1,16}$/.test(k) || !/^[A-Za-z0-9._-]{0,24}$/.test(sv)) return reply(400, 'bad query');
      parts.push(`${k}=${sv}`);
      q[k] = sv;
    }
    qs = parts.join('&');
  }

  // fərdiləşdirmə qaydaları serverdə də tətbiq olunur
  const prof = profileOf(rid);
  if (p === '/mode') {
    const mm = parseInt(q.m, 10);
    if (!modeAllowed(prof, mm)) return reply(403, 'bu mod bu robot üçün söndürülüb');
    if (!capsAllowMode(robot.caps, mm)) return reply(409, 'bu robotda həmin rejim üçün lazım olan sensor yoxdur');
  }
  if (p === '/servo' && prof.modules.servo === false) return reply(403, 'servo modulu söndürülüb');
  if (p === '/servo' && robot.caps && !robot.caps.servo) return reply(409, 'bu robotda servo yoxdur');
  if (p === '/laser' && prof.modules.laser === false) return reply(403, 'lazer modulu söndürülüb');
  if (p === '/laser' && !(robot.caps && robot.caps.laser)) return reply(409, 'bu robotda lazer yoxdur');

  if (!sendToRobot(robot, p, qs, c, id)) return reply(429, 'busy');
}

// ---------------------------------------------------------------- heartbeat / shutdown
const hb = setInterval(() => {
  for (const w of [...wssUI.clients, ...wssRobot.clients]) {
    if (w.isAlive === false) { w.termWhy = 'ping cavabı gəlmədi (robot dondu və ya Wi-Fi zəifdir)'; w.terminate(); continue; }
    w.isAlive = false;
    try { w.ping(); } catch (_) { /* ignore */ }
  }
}, HEARTBEAT_MS);

function shutdown(sig) {
  console.log(`${sig}: söndürülür…`);
  clearInterval(hb);
  for (const w of [...wssUI.clients, ...wssRobot.clients]) {
    try { w.close(1001, 'server restart'); } catch (_) { /* ignore */ }
  }
  server.close();
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
// gözlənilməz xəta serveri söndürməsin (robotlar hamısı qopar, siyahı "yarımçıq" görünərdi) — loga yaz və davam et
process.on('uncaughtException', (e) => console.error('XƏTA (uncaughtException):', e));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`SMARS Hub hazırdır: port ${PORT} (konfiqurasiya: ${CONFIGURED ? 'OK' : 'EKSİKDİR'})`);
});
