// Dev-only: ESP32 firmware-ini (firmware/smars_robot/smars_robot.ino) kompüterdə stub başlıqlarla kompilyasiya edib
// serverin protokolu ilə sınayır. İki variant: standart (bütün sensorlar) və HAS_IR = HAS_SERVO_ARM = false.
//   node firmware/test/check-firmware.mjs
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ino = path.join(here, '..', 'smars_robot', 'smars_robot.ino');
const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fwcheck-'));
let failed = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) failed++; };

function build(name, sketch, defs = []) {
  const bin = path.join(tmp, name);
  execFileSync('c++', ['-std=c++17', '-Wall', '-Wextra', '-Wno-unused-parameter', '-Wno-unused-const-variable',
    '-Wno-unused-variable', `-I${path.join(here, 'shim')}`, `-DSKETCH="${sketch}"`, ...defs, path.join(here, 'firmware_host.cpp'), '-o', bin],
  { stdio: ['ignore', 'inherit', 'pipe'] });
  const out = execFileSync(bin).toString();
  const res = {};
  let hello = null, p = '', laserAfter = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('HELLO ')) hello = JSON.parse(line.slice(6));
    else if (line.startsWith('PATH ')) p = line.slice(5);
    else if (line.startsWith('LASER_AFTER_DISCONNECT ')) laserAfter = Number(line.slice(23));
    else if (line.startsWith('RES ')) { const m = JSON.parse(line.slice(4)); res[m.id] = m; }
  }
  return { hello, res, path: p, laserAfter };
}

console.log('Kompilyasiya + standart variant (bütün sensorlar)');
{
  const { hello, res, path: wsPath } = build('fw_full', ino);
  ok(true, 'smars_robot.ino xətasız kompilyasiya olundu (-Wall -Wextra)');
  ok(hello.t === 'hello' && hello.id === 'smars-ddeeff' && hello.hw === 'aabbccddeeff' && hello.name === 'SMARS EEFF' && hello.lock === true,
    'ROBOT_ID boş → ID və ad MAC-dan avtomatik: ' + hello.id + ' / ' + hello.name + ' (hw ' + hello.hw + ')');
  const tag = createHash('sha256').update('smars-pw:smars-ddeeff:1234abcd').digest('hex').slice(0, 16);
  ok(hello.pwtag === tag, 'pwtag = sha256("smars-pw:id:parol")[0..8] (server ilə uyğun): ' + hello.pwtag);
  ok(JSON.stringify(hello.caps) === JSON.stringify({ ir: 3, us: true, shovel: true, servo: true, laser: false, battery: false, dock: false }), 'caps: ' + JSON.stringify(hello.caps));
  ok(wsPath === '/ws/robot?id=smars-ddeeff&hw=aabbccddeeff', 'WebSocket yolu (ID + MAC): ' + wsPath);
  const st = res[1];
  ok(st.c === 200 && st.d.caps.ir === 3 && st.d.nick === 'SMARS EEFF' && st.d.id === 'smars-ddeeff' && Array.isArray(st.d.ir) && st.d.gripAngle === 90, '/status: caps, nick, ir[], servo');
  ok(res[2].c === 403 && res[3].c === 200, '/auth: səhv → 403, düz → 200');
  ok(res[4].c === 200 && res[4].d === '2' && res[5].c === 200, '/mode 2 və 3 qəbul olunur');
  const groups = res[7].d.g.map((g) => g.i);
  ok(res[7].c === 200 && groups.join(',') === 'gen,ir,dst,avd,lf,arn,srv', '/settings: 7 qrup');
  ok(res[8].c === 200, '/servo işləyir');
  ok(res[9].c === 403, '/wifi cloud-dan bağlıdır (403)');
  ok(res[10].c === 200 && res[10].d === 'FORWARD', 'əl rejimində /tank dir=F');
  ok(res[12].c === 409, 'avto rejimdə /tank dir → 409');
  ok(res[13].c === 400, 'olmayan rejim → 400');
  ok(res[30].c === 429, '10 səhv paroldan sonra blok (429)');
  ok(res[31].c === 200, '5 dəqiqədən sonra blok açılır');
  ok(res[32].c === 200, 'URL-kodlu parol düzgün oxunur');
  ok(res[33].c === 404, 'naməlum yol → 404');
  ok(res[40].c === 409 && res[1].d.laser === undefined, 'lazersiz robot: /laser → 409, status-da laser yoxdur');
  const e = res[1].d.esp || {};
  ok(Math.abs(e.t - 47.25) < 0.2 && e.v === undefined && e.rst === 'elektrik verildi' && e.bo === 0 && typeof e.up === 'number',
    '/status esp: temperatur ' + e.t + ' °C, gərginlik yoxdur (hardware-siz), son başlama: ' + e.rst);
}

console.log('Brownout (gərginlik düşməsi) ilə yenidən başlama + gərginlik bölücüsü (VSENSE_PIN = 4)');
{
  const src = readFileSync(ino, 'utf8').replace(/static constexpr int\s+VSENSE_PIN\s*=\s*-1;/, 'static constexpr int   VSENSE_PIN   = 4;');
  const v = path.join(tmp, 'vsense.ino');
  writeFileSync(v, src);
  const { res } = build('fw_bod', v, ['-DHOST_RESET_REASON=ESP_RST_BROWNOUT']);
  const e = res[1].d.esp || {};
  ok(e.bo === 1 && e.bod === 1 && /GƏRGİNLİK DÜŞDÜ/.test(e.rst), 'brownout aşkarlandı və sayıldı: ' + e.rst + ', say ' + e.bod);
  ok(e.v === 3.3, 'bölücü ilə gərginlik: ' + e.v + ' V (1650 mV × 2)');
}

console.log('Əl ilə verilmiş ID və ad');
{
  const src = readFileSync(ino, 'utf8')
    .replace(/const char\* const ROBOT_ID\s*=\s*"";/, 'const char* const ROBOT_ID = "smars-07";')
    .replace(/const char\* const ROBOT_NICK\s*=\s*"";/, 'const char* const ROBOT_NICK = "Kürək SMARS";');
  const v = path.join(tmp, 'named.ino');
  writeFileSync(v, src);
  const { hello, res, path: p2 } = build('fw_named', v);
  ok(hello.id === 'smars-07' && hello.name === 'Kürək SMARS' && hello.hw === 'aabbccddeeff', 'hello: ' + hello.id + ' / ' + hello.name);
  ok(p2 === '/ws/robot?id=smars-07&hw=aabbccddeeff' && res[1].d.id === 'smars-07', 'yol və /status-da əl ilə verilmiş ID');
}

console.log('Lazerli variant (HAS_LASER = true, HAS_IR = false — lazer GPIO5-də)');
{
  const src = readFileSync(ino, 'utf8')
    .replace(/const bool HAS_IR\s*=\s*true;/, 'const bool HAS_IR         = false;')
    .replace(/const bool HAS_LASER\s*=\s*false;/, 'const bool HAS_LASER      = true;');
  const v = path.join(tmp, 'laser.ino');
  writeFileSync(v, src);
  const { hello, res, laserAfter } = build('fw_laser', v);
  ok(hello.caps.laser === true && hello.caps.ir === 0, 'caps: laser true, ir 0');
  ok(res[40].c === 200 && res[40].d === '1' && res[41].d.laser === 1, '/laser?on=1 → yanır, status laser=1');
  ok(res[42].c === 200 && res[42].d === '0', '/laser?on=0 → sönür');
  ok(laserAfter === 0, 'cloud bağlantısı kəsiləndə cloud-dan yandırılmış lazer avtomatik sönür');
  ok(res[44].c === 200 && res[44].d === '0', '/laser (arqumentsiz) → cari vəziyyət');
}

console.log('Səhv konfiqurasiya: HAS_LASER = true və HAS_IR = true (ikisi də GPIO5)');
{
  const src = readFileSync(ino, 'utf8').replace(/const bool HAS_LASER\s*=\s*false;/, 'const bool HAS_LASER      = true;');
  const v = path.join(tmp, 'conflict.ino');
  writeFileSync(v, src);
  let err = '';
  try { build('fw_conflict', v); } catch (e) { err = String(e.stderr || e.message); }
  ok(/LASER_PIN IR sensorun pini/.test(err), 'kompilyasiya aydın mesajla dayanır: "LASER_PIN IR sensorun pini ilə eynidir (GPIO5 = S3)…"');
}

console.log('IR və servo olmayan variant (HAS_IR = false, HAS_SERVO_ARM = false)');
{
  const src = readFileSync(ino, 'utf8')
    .replace(/const bool HAS_IR\s*=\s*true;/, 'const bool HAS_IR         = false;')
    .replace(/const bool HAS_SERVO_ARM\s*=\s*true;/, 'const bool HAS_SERVO_ARM  = false;');
  ok(/HAS_IR\s*=\s*false/.test(src) && /HAS_SERVO_ARM\s*=\s*false/.test(src), 'variant hazırlandı');
  const v = path.join(tmp, 'noir.ino');
  writeFileSync(v, src);
  const { hello, res } = build('fw_noir', v);
  ok(hello.caps.ir === 0 && hello.caps.servo === false && hello.caps.us === true && hello.caps.shovel === true, 'caps: ir 0, servo yox, HC-SR04 + kürək var');
  ok(res[1].d.ir === undefined && res[1].d.gripAngle === undefined, '/status-da ir[] və servo bucaqları yoxdur');
  ok(res[4].c === 409 && res[5].c === 409, 'line following və arena → 409');
  ok(res[11].c === 200, 'maneədən qaçma işləyir');
  const groups = res[7].d.g.map((g) => g.i);
  ok(groups.join(',') === 'gen,dst,avd' && res[7].d.s.every((s) => ['gen', 'dst', 'avd'].includes(s.g)), '/settings: yalnız gen, dst, avd (' + groups.join(',') + ')');
  ok(res[8].c === 409, '/servo → 409');
}

console.log(failed ? `\n${failed} yoxlama UĞURSUZ` : '\nFirmware yoxlamaları keçdi ✓');
process.exit(failed ? 1 : 0);
