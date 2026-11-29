#!/usr/bin/env node
'use strict';
/* Avtomatik sınaq: serveri, 2 virtual robotu və 1 "köhnə" (ID-siz) robotu başladır, UI kimi qoşulur və yoxlayır. */
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const WebSocket = require('ws');

const PORT = 3900 + Math.floor(Math.random() * 90);
const KEY = 'test-robot-key-123';
const ADMIN = 'admin-parol-1';
const DATA = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'smarshub-'));
const root = path.join(__dirname, '..');
const procs = [];
let failed = 0;
const ok = (c, msg) => { console.log((c ? '  ✓ ' : '  ✗ ') + msg); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(p) {
  return new Promise((res) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, (r) => {
      let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => res({ s: r.statusCode, b, h: r.headers }));
    }).on('error', () => res({ s: 0, b: '' }));
  });
}

function uiClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/ui`);
  const st = { ws, list: [], msgs: [], pend: new Map(), id: 1 };
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    st.msgs.push(m);
    if (m.t === 'robots') st.list = m.list;
    if (m.t === 'res' && st.pend.has(m.id)) { st.pend.get(m.id)(m); st.pend.delete(m.id); }
  });
  st.open = new Promise((r) => ws.on('open', r));
  st.req = (r, p, q) => new Promise((res) => {
    const id = st.id++; st.pend.set(id, res);
    ws.send(JSON.stringify({ t: 'req', id, r, p, q }));
    setTimeout(() => { if (st.pend.has(id)) { st.pend.delete(id); res({ c: -1 }); } }, 6000);
  });
  st.wait = async (pred, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const m = st.msgs.find(pred); if (m) return m; await sleep(50); }
    return null;
  };
  return st;
}

(async () => {
  const env = { ...process.env, PORT: String(PORT), ROBOT_KEY: KEY, UI_PASSWORD: ADMIN, DATA_DIR: DATA };
  const srv = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(srv);
  srv.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write('[srv] ' + d));
  srv.stderr.on('data', (d) => process.stdout.write('[srv!] ' + d));
  await sleep(700);

  console.log('HTTP');
  const h = await get('/healthz'); ok(h.s === 200 && JSON.parse(h.b).configured === true, '/healthz configured');
  for (const p of ['/', '/robots', '/robot/smars-sim-1', '/about', '/guide', '/nope']) {
    const r = await get(p); ok(r.s === 200 && r.b.includes('id="app"'), `${p} → index.html`);
  }
  const js = await get('/app.js'); ok(js.s === 200 && /javascript/.test(js.h['content-type']), '/app.js');
  const css = await get('/app.css'); ok(css.s === 200 && /css/.test(css.h['content-type']), '/app.css');
  const trav = await get('/..%2fserver.js'); ok(trav.s !== 200, `path traversal bloklanır (${trav.s})`);
  ok(/script-src 'self'/.test(js.h['content-security-policy'] || ''), 'CSP başlığı');

  console.log('Robotlar');
  const sim = spawn(process.execPath, ['tools/sim-robot.js', '--url', `ws://127.0.0.1:${PORT}`, '--key', KEY, '--count', '2', '--pw', '1234'], { cwd: root, stdio: 'ignore' });
  procs.push(sim);
  // ID-siz köhnə firmware
  const legacy = new WebSocket(`ws://127.0.0.1:${PORT}/ws/robot`, { headers: { Authorization: 'Bearer ' + KEY } });
  legacy.on('message', (d) => {
    const m = /^R\|(\d+)\|([^?]*)/.exec(d.toString());
    if (m) legacy.send(JSON.stringify({ t: 'res', id: Number(m[1]), c: 200, d: m[2] === '/status' ? { mode: 0, dist: 42, rssi: -60 } : 'ok' }));
  });
  await new Promise((r) => legacy.on('open', r));
  legacy.send(JSON.stringify({ t: 'hello', fw: 'legacy-1' }));
  const bad = new WebSocket(`ws://127.0.0.1:${PORT}/ws/robot`, { headers: { Authorization: 'Bearer wrong-key-000000' } });
  const badRes = await new Promise((r) => { bad.on('unexpected-response', (_, res) => r(res.statusCode)); bad.on('open', () => r(200)); bad.on('error', () => r(-1)); });
  ok(badRes === 401, 'yanlış robot açarı → 401');
  await sleep(1200);

  console.log('UI — siyahı girişsiz');
  const u = uiClient(); await u.open;
  const hello = await u.wait((m) => m.t === 'hello');
  ok(!!hello && hello.admin === true, 'qoşulan kimi hello (giriş yoxdur), admin parolu var');
  await u.wait((m) => m.t === 'robots');
  await sleep(300);
  const ids = u.list.map((r) => r.id).sort();
  ok(JSON.stringify(ids) === JSON.stringify(['smars-1', 'smars-sim-1', 'smars-sim-2']), 'siyahıda 3 robot (parolsuz): ' + ids.join(', '));
  ok(u.list.every((r) => r.on), 'hamısı onlayn');
  const r1 = u.list.find((r) => r.id === 'smars-sim-1'), r2 = u.list.find((r) => r.id === 'smars-sim-2');
  ok(r1.nick === 'Virtual SMARS 1' && r1.name === 'Virtual SMARS 1', 'robotun nickname-i görünür: ' + r1.name);
  ok(r1.caps && r1.caps.ir === 3 && r1.caps.shovel === true, 'robot 1 sensorları: IR×3, kürək');
  ok(r2.caps && r2.caps.ir === 0 && r2.caps.us === true, 'robot 2 sensorları: IR yoxdur, HC-SR04 var');
  ok(r1.lock === true, 'robot parolla qorunur (lock)');
  ok((u.list.find((r) => r.id === 'smars-1') || {}).fw === 'legacy-1', 'köhnə firmware smars-1 kimi qeydə alındı');

  console.log('Robotun kilidi');
  ok((await u.req('smars-sim-1', '/status')).c === 401, 'kilidi açılmamış robota əmr → 401');
  u.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-1', pw: 'səhv' }));
  const bad1 = await u.wait((m) => m.t === 'unlock' && m.r === 'smars-sim-1');
  ok(bad1 && bad1.ok === false && /yanlış/.test(bad1.msg), 'səhv parol robot tərəfindən rədd edilir: ' + (bad1 && bad1.msg));
  u.msgs.length = 0;
  u.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-1', pw: '1234' }));
  const good = await u.wait((m) => m.t === 'unlock' && m.r === 'smars-sim-1');
  ok(good && good.ok === true && typeof good.token === 'string', 'düz parol → kilid açıldı, sessiya tokeni');
  const s = await u.req('smars-sim-1', '/status');
  ok(s.c === 200 && typeof s.d.dist === 'number' && s.d.caps.ir === 3, '/status smars-sim-1 (caps daxil)');
  ok((await u.req('smars-sim-2', '/status')).c === 401, 'digər robot hələ də kilidlidir');
  u.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-2', pw: '1234' }));
  ok(!!(await u.wait((m) => m.t === 'unlock' && m.r === 'smars-sim-2' && m.ok)), 'robot 2-nin kilidi açıldı');
  const s2 = await u.req('smars-sim-2', '/settings');
  ok(s2.c === 200 && Array.isArray(s2.d.s) && !s2.d.g.some((g) => g.i === 'line'), '/settings robot 2: IR olmadığı üçün line qrupu yoxdur');
  ok((await u.req('smars-sim-2', '/mode', { m: '2' })).c === 409, 'IR-sız robotda line following → 409 (serverdə)');
  ok((await u.req('smars-sim-2', '/mode', { m: '3' })).c === 409, 'IR-sız robotda arena → 409');
  ok((await u.req('smars-sim-2', '/mode', { m: '1' })).c === 200, 'IR-sız robotda maneədən qaçma işləyir');
  ok((await u.req('smars-sim-2', '/servo', { grip: '90' })).c === 409, 'servosuz robotda servo → 409');
  ok((await u.req('smars-sim-1', '/mode', { m: '2' })).c === 200, 'robot 1-də line following-ə keçid');

  console.log('ESP32 sağlamlığı');
  await sleep(4300);                                  // server /status-u 4 san-dən bir soruşur
  const e1 = ((u.list.find((r) => r.id === 'smars-sim-1') || {}).last || {}).esp || {};
  const e2 = ((u.list.find((r) => r.id === 'smars-sim-2') || {}).last || {}).esp || {};
  ok(typeof e1.t === 'number' && e1.t > 30 && e1.v === 3.31 && e1.bo === false, `siyahıda robot 1: ${e1.t} °C, ${e1.v} V`);
  ok(e2.bo === true && e2.bod === 3 && /GƏRGİNLİK/.test(e2.rst || '') && e2.v === null, 'robot 2: brownout xəbəri (3 dəfə), gərginlik ölçülmür');

  console.log('Lazer');
  ok(r1.caps.laser === true && r2.caps.laser === false, 'caps: robot 1-də lazer var, robot 2-də yoxdur');
  const lz = await u.req('smars-sim-1', '/laser', { on: '1' });
  ok(lz.c === 200 && lz.d === '1', 'robot 1: /laser on=1 → yandı');
  await sleep(200);
  ok((u.list.find((r) => r.id === 'smars-sim-1').last || {}).laser === true, 'siyahıda lazerin vəziyyəti yeniləndi');
  ok((await u.req('smars-sim-1', '/status')).d.laser === 1, '/status laser=1');
  ok((await u.req('smars-sim-1', '/laser', { on: '0' })).d === '0', 'robot 1: /laser on=0 → söndü');
  ok((await u.req('smars-sim-2', '/laser', { on: '1' })).c === 409, 'lazersiz robot: /laser → 409 (serverdə)');
  const lzx = uiClient(); await lzx.open; await lzx.wait((m) => m.t === 'robots');
  ok((await lzx.req('smars-sim-1', '/laser', { on: '1' })).c === 401, 'kilidi açılmamış brauzer lazeri yandıra bilməz');
  lzx.ws.close();
  ok((await u.req('smars-sim-1', '/tank', { dir: 'F' })).c === 409, 'avto rejimdə sürmə robotda rədd edilir');
  ok((await u.req('smars-sim-1', '/wifi')).c === 404, 'icazəsiz yol → 404');
  ok((await u.req('smars-sim-1', '/auth', { pw: '1234' })).c === 404, '/auth-u sayt birbaşa çağıra bilməz');
  ok((await u.req('smars-sim-1', '/tank', { dir: 'F;rm' })).c === 400, 'pis query → 400');

  const v = uiClient(); await v.open; await v.wait((m) => m.t === 'robots');
  ok((await v.req('smars-sim-1', '/status')).c === 401, 'başqa brauzer: kilidli');
  v.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-1', token: good.token }));
  ok(!!(await v.wait((m) => m.t === 'unlock' && m.ok)), 'saxlanmış token ilə sessiya bərpa olunur (parolsuz)');
  ok((await v.req('smars-sim-1', '/status')).c === 200, 'token sonrası əmrlər işləyir');
  v.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-2', token: good.token }));
  ok(!!(await v.wait((m) => m.t === 'unlock' && m.r === 'smars-sim-2' && m.ok === false)), 'bir robotun tokeni başqasını açmır');
  v.ws.send(JSON.stringify({ t: 'lock', r: 'smars-sim-1', token: good.token }));
  await v.wait((m) => m.t === 'locked');
  ok((await v.req('smars-sim-1', '/status')).c === 401, '"Kilidlə" → yenidən kilidli');
  const w2 = uiClient(); await w2.open; await w2.wait((m) => m.t === 'hello');
  w2.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-1', token: good.token }));
  ok(!!(await w2.wait((m) => m.t === 'unlock' && m.ok === false)), 'kilidlənmiş token etibarsızdır');

  u.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-1', pw: '1234' }));
  const lg1 = await u.wait((m) => m.t === 'unlock' && m.r === 'smars-1');
  ok(lg1 && lg1.ok === false, 'köhnə (parolsuz) firmware robot parolu ilə açılmır');
  u.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-1', pw: ADMIN }));
  ok(!!(await u.wait((m) => m.t === 'unlock' && m.r === 'smars-1' && m.ok)), 'admin parolu (UI_PASSWORD) köhnə robotu açır');
  ok((await u.req('smars-1', '/status')).c === 200, 'köhnə robota əmr işləyir');
  ok((await u.req('yoxdur', '/status')).c === 401, 'olmayan robot → 401');

  console.log('Fərdiləşdirmə');
  v.ws.send(JSON.stringify({ t: 'profile', r: 'smars-sim-1', data: { name: 'Hack' } }));
  ok(!!(await v.wait((m) => m.t === 'notice' && m.level === 'error')), 'kilidli robotun profilini dəyişmək olmur');
  u.ws.send(JSON.stringify({ t: 'profile', r: 'smars-sim-1', data: { name: 'Kürək <b>', color: '#ff2244', modes: { line: false }, modules: { servo: false, ir: false }, hiddenGroups: ['line'] } }));
  ok(!!(await u.wait((m) => m.t === 'notice' && m.level === 'ok')), 'profil saxlanıldı');
  await sleep(400);
  const p1 = u.list.find((r) => r.id === 'smars-sim-1');
  ok(p1.profile.modes.line === false && p1.profile.modules.servo === false, 'profil siyahıda yeniləndi');
  ok(p1.name === 'Kürək b' && p1.nick === 'Virtual SMARS 1', 'fərdi ad təmizləndi, nickname qalır: ' + p1.name);
  const st2 = await u.req('smars-sim-1', '/status');
  ok(st2.d.mode === 0, 'söndürülmüş rejimdə olan robot avtomatik əl idarəsinə keçirildi');
  ok((await u.req('smars-sim-1', '/mode', { m: '2' })).c === 403, 'söndürülmüş line following → 403');
  ok((await u.req('smars-sim-1', '/servo', { grip: '90' })).c === 403, 'söndürülmüş servo → 403');
  await sleep(700);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'profiles.json'), 'utf8'));
  ok(saved['smars-sim-1'] && saved['smars-sim-1'].modes.line === false && saved['smars-sim-1'].nick === 'Virtual SMARS 1', 'profiles.json diskə yazıldı (nickname daxil)');

  console.log('Oflayn / silmə');
  legacy.close();
  await sleep(500);
  const lg = u.list.find((r) => r.id === 'smars-1');
  ok(lg && lg.on === false, 'qopan robot oflayn kimi siyahıda qalır');
  v.ws.send(JSON.stringify({ t: 'forget', r: 'smars-1' }));
  ok(!!(await v.wait((m) => m.t === 'notice' && m.level === 'error')), 'kilidi açılmamış robotu silmək olmur');
  u.ws.send(JSON.stringify({ t: 'forget', r: 'smars-1' }));
  await sleep(400);
  ok(!u.list.find((r) => r.id === 'smars-1'), 'oflayn robot silindi');
  u.ws.send(JSON.stringify({ t: 'forget', r: 'smars-sim-2' }));
  ok(!!(await u.wait((m) => m.t === 'notice' && m.level === 'warn')), 'onlayn robotu silmək olmur');
  const pub = JSON.parse((await get('/api/public')).b);
  ok(pub.online === 2, '/api/public online=' + pub.online);

  console.log('Səhv cəhd limiti');
  const x = uiClient(); await x.open; await x.wait((m) => m.t === 'hello');
  let blocked = null;
  for (let k = 0; k < 7 && !blocked; k++) {
    x.msgs.length = 0;
    x.ws.send(JSON.stringify({ t: 'unlock', r: 'smars-sim-2', pw: 'yanlis' + k }));
    const mm = await x.wait((m) => m.t === 'unlock');
    if (mm && /Çox səhv/.test(mm.msg || '')) blocked = mm;
  }
  ok(!!blocked, 'çox səhv parol cəhdi → müvəqqəti blok: ' + (blocked && blocked.msg));

  console.log('Eyni ID ilə iki robot (əvvəllər bir-birini növbə ilə atırdı)');
  // raw robot: verilən id/hw ilə qoşulur, R|..| sorğularına cavab verir, bağlanma kodlarını yazır
  const rawRobot = (q, hello) => {
    const r = { closes: [] };
    r.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/robot${q}`, { headers: { Authorization: 'Bearer ' + KEY } });
    r.ws.on('message', (d) => {
      const m = /^R\|(\d+)\|([^?]*)/.exec(d.toString());
      if (m) r.ws.send(JSON.stringify({ t: 'res', id: Number(m[1]), c: 200, d: m[2] === '/status' ? { mode: 0, dist: 50 } : 'ok' }));
    });
    r.ws.on('close', (code) => r.closes.push(code));
    r.open = new Promise((res) => r.ws.on('open', () => { if (hello) r.ws.send(JSON.stringify(hello)); res(); }));
    return r;
  };
  const dA = rawRobot('?id=dup-bot&hw=aaaaaaaa1111', { t: 'hello', fw: 'x', id: 'dup-bot', hw: 'aaaaaaaa1111', name: 'Robot A', lock: false, caps: { ir: 3, us: true } });
  await dA.open; await sleep(400);
  const dB = rawRobot('?id=dup-bot&hw=bbbbbbbb2222', { t: 'hello', fw: 'x', id: 'dup-bot', hw: 'bbbbbbbb2222', name: 'Robot B', lock: false, caps: { ir: 0, us: true } });
  await dB.open; await sleep(3500);
  const dupList = u.list.filter((r) => r.on && /^dup-bot/.test(r.id)).map((r) => r.id + '=' + r.nick).sort();
  ok(dupList.length === 2 && dupList.includes('dup-bot=Robot A') && dupList.includes('dup-bot-2222=Robot B'), 'fərqli robotlar (hw fərqli): ikisi də siyahıda: ' + dupList.join(', '));
  ok(dA.closes.length === 0 && dB.closes.length === 0, 'heç biri atılmadı (3.5 san ərzində)');
  const lB = u.list.find((r) => r.id === 'dup-bot-2222'), lA = u.list.find((r) => r.id === 'dup-bot');
  ok(lB && lB.dup === 'dup-bot' && lA && lA.dupWarn === true, 'saytda "ID təkrarlanır" xəbərdarlığı (dup / dupWarn)');
  dB.ws.send(JSON.stringify({ t: 'hello', fw: 'x', id: 'dup-bot', hw: 'bbbbbbbb2222', name: 'Robot B' }));
  await sleep(600);
  ok(dA.closes.length === 0 && !!u.list.find((r) => r.id === 'dup-bot-2222' && r.on), 'təkrar hello alternativ ID-dəki robotu yerindən oynatmır');
  const dA2 = rawRobot('?id=dup-bot&hw=aaaaaaaa1111', { t: 'hello', fw: 'x', id: 'dup-bot', hw: 'aaaaaaaa1111', name: 'Robot A', lock: false });
  await dA2.open; await sleep(600);
  ok(dA.closes.includes(4000) && dA2.closes.length === 0 && dB.closes.length === 0, 'eyni robot (eyni hw) yenidən qoşulanda köhnə bağlantını əvəz edir');
  const cA = (u.list.find((r) => r.id === 'dup-bot') || {}).conn || {};
  ok(cA.drops10 === 1 && /əvəz etdi/.test((cA.lastDrop || {}).why || ''), 'diaqnostika: qopma sayı və səbəbi: ' + ((cA.lastDrop || {}).why));
  ok(typeof hello.inst === 'string' && hello.inst.length > 0 && typeof hello.boot === 'number', 'hello-da server instansiyası (replika diaqnostikası): ' + hello.inst);
  const dl1 = rawRobot('', { t: 'hello', fw: 'legacy-1' });
  await dl1.open; await sleep(400);
  const dl2 = rawRobot('', { t: 'hello', fw: 'legacy-1' });
  await dl2.open; await sleep(3500);
  const dlegs = u.list.filter((r) => r.on && /^smars-1(-\d+)?$/.test(r.id)).map((r) => r.id).sort();
  ok(dlegs.join(',') === 'smars-1,smars-1-2' && dl1.closes.length === 0 && dl2.closes.length === 0, 'iki köhnə (ID-siz) robot: ikisi də görünür: ' + dlegs.join(', '));
  dl1.ws.terminate(); await sleep(200);
  const dl3 = rawRobot('', { t: 'hello', fw: 'legacy-1' });
  await dl3.open; await sleep(3500);
  ok(dl2.closes.length === 0 && !!u.list.find((r) => r.id === 'smars-1' && r.on), 'qopub qayıdan köhnə robot ölü bağlantını əvəz edir');
  [dA2, dB, dl2, dl3].forEach((r) => r.ws.close());

  procs.forEach((p) => p.kill());
  try { u.ws.close(); v.ws.close(); w2.ws.close(); x.ws.close(); } catch (_) { /* */ }
  console.log(failed ? `\n${failed} yoxlama UĞURSUZ` : '\nBütün yoxlamalar keçdi ✓');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); process.exit(1); });
