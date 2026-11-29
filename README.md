# SMARS Control Hub

Bir neçə SMARS robotunu (ESP32) internet üzərindən idarə etmək üçün sayt. Railway-də işləyir.

```
Brauzer (sayt)  <--WSS-->  SMARS Hub (Railway)  <--WSS-->  SMARS robot × N
```

Hər robot serverə özü qoşulur (çıxan bağlantı), ona görə router-də port açmaq lazım deyil.

**Giriş modeli:**
* **Robotlar siyahısı hamıya açıqdır.** Parol yoxdur; WebSocket ilə qoşulan bütün robotlar öz
  nickname-i, sensorları və vəziyyəti ilə görünür.
* **Robotu idarə etmək üçün onun parolu lazımdır.** Robota basanda parol soruşulur. Parol
  ESP32-nin öz kodundadır (`CONTROL_PASSWORD`): server onu robota göndərir, yoxlamanı robot edir.
  Server parolu saxlamır. Uğurlu girişdən sonra brauzer 12 saatlıq sessiya alır.
* **Robot taxılmış sensor və modullarını özü bildirir** (`HAS_IR`, `HAS_ULTRASONIC`, `HAS_SHOVEL`,
  `HAS_SERVO_ARM`, `HAS_LASER`). Məsələn, IR yoxdursa həmin robotun panelində line following və arena olmur;
  server də bu rejimləri bloklayır (409).

## Saytda nələr var

| Səhifə | Nə edir |
|---|---|
| **Ana səhifə** `/` | Layihə haqqında, onlayn robot sayı, necə işləyir |
| **Robotlar** `/robots` | **Girişsiz.** WebSocket ilə qoşulan bütün SMARS-ların canlı siyahısı: nickname, ID, sensorlar (IR ×3, HC-SR04, Kürək, Servo…), 🔒/🔓, rejim, batareya, məsafə, Wi-Fi, gecikmə, baxanlar. Axtarış və "yalnız onlayn" filtri var |
| **İdarəetmə** `/robot/<id>` | Əvvəl robotun parolu soruşulur, sonra idarə paneli açılır (aşağıda ətraflı) |
| **Simulyasiya** `/sim` | Brauzerdə 3D SMARS: real robotun bütün funksiyaları, giriş tələb etmir (aşağıda ətraflı) |
| **Qoşulma** `/guide` | Railway deploy, firmware qoşulması, protokol, problemlər |
| **Haqqında** `/about` | SMARS və platforma haqqında |

İdarəetmə səhifəsində:

* **İdarəetmə tabı:**
  * sürüş rejimləri: yalnız robotda sensoru olanlar;
  * D-pad, klaviatura (↑↓←→ / WASD, boşluq = STOP, Esc = əl idarəsi) və sürət;
  * HC-SR04 məsafəsi, IR sensorlar, servo;
  * **lazer kartı** (YANDIR / SÖNDÜR): yalnız robot kodunda `HAS_LASER = true` olanda görünür;
  * **ESP32 kartı**: çipin temperaturu, gərginlik, son yenidən başlamanın səbəbi və gərginlik düşməsi
    (brownout) sayı. Robotlar siyahısındakı kartda da 🌡 temperatur və "⚡ gərginlik düşdü" nişanı görünür;
  * **batareya / şarj kartı:** faiz, gərginlik, şarj gedir/yox və dok vəziyyəti. Kart yalnız firmware
    `/status`-da `bat` göndərəndə görünür;
  * robotun öz ayarları.
* **Fərdiləşdirmə tabı:** hər robot üçün ayrıca:
  * görünən ad və rəng;
  * **rejimləri aç-söndür:** maneədən qaçma, line following, arena, **şarja qayıt**;
  * **panelləri aç-söndür:** IR, ultrasəs, servo, ayarlar, batareya;
  * robot ayar qruplarını gizlətmək;
  * hazır şablonlar: "Yalnız əl idarəsi", "Kürək + HC-SR04", "Line follower".

  Fərdiləşdirmə serverdə saxlanılır və bu robota baxan hər kəsə tətbiq olunur. Söndürülmüş rejim
  **serverdə də bloklanır** (403). Robot həmin vaxt o rejimdə işləyirsə, avtomatik əl idarəsinə
  (STOP) keçirilir.
* **Məlumat tabı:** nickname, sensorlar, kilid, firmware, nə vaxtdan qoşulub, gecikmə, Wi-Fi.
  Oflayn robotu siyahıdan silmək də buradandır.
* **🔒 Kilidlə** düyməsi bu cihazda robotun sessiyasını bağlayır. Naviqasiyadakı "Kilidlə"
  bütün açılmış robotları bağlayır.

## 3D simulyasiya (`/sim`)

Robot modeli SMARS CAD fayllarından gəlir: `chassis_SL`, master/slave təkərlər, `mechanical_track`
halqaları, TCRT5000 kaseti, kürək və orijinal ultrasəs korpusu. Fayllar `public/models/smars.bin`
və `smars.json`-dadır. Arduino lövhəsi və servo qolu sxematikdir, çünki onlar CAD-də yoxdur.

Simulyasiya **real robotla eyni protokolla** işləyən virtual robotdur
(`/status /mode /tank /servo /settings /set /reset`). Ona görə idarə paneli dəyişmədən ona qoşulur:
D-pad, klaviatura, sürət, rejimlər, HC-SR04, IR, servo, ayarlar və fərdiləşdirmə hamısı eyni işləyir.

| Nə | Necə simulyasiya olunur |
|---|---|
| Sürmə | Tank (differensial) kinematikası. Tırtıl halqaları və təkərlər hərəkətə uyğun fırlanır. Əl rejimində 0.7 san əmr gəlməsə robot dayanır (ölü-adam dayanması) |
| HC-SR04 | ±15° konus, 2–400 sm, ~16 Hz. Obyektin hündürlüyü nəzərə alınır. 2 sm-dən yaxın kor zona var (999) |
| TCRT5000 ×3 | Hər sensor yerin rəngini öz CAD mövqeyindən (±16.1 mm, 68 mm irəlidə) oxuyur, faiz və qara/ağ olaraq |
| Toqquşma | Gövdə, tırtıllar və U-kürəyin qanadları divar və maneələrə dəyir. Kublar kürəklə itələnir |
| Toqquşmada sürüşmə | Divara yanakı dəyən robot onun boyu sürüşür, küncü dəyəndə "düzlənir". Düz divara dirənəndə isə dayanır |
| Rejimlər | Əl idarəsi; maneədən qaçma (geri çəkil + dön, bamper kimi ilişmə); line following (3 sensor); arena (kubu tap → tuşla → itələ, kənarı IR ilə gör); **şarja qayıt** (aşağıda) |
| Batareya | 2S 800 mAh: yük cərəyanı (0.12 A + mühərriklər), şarj (IP2326: 1 A, ~90%-dən sonra CV), faiz ↔ gərginlik əyrisi firmware ilə eynidir. 1% qalanda robot dayanır |

Səhnələr: **Xətt trası**, **Maneələr**, **Arena (kub çıxar)**, **Şarj stansiyası**.

### Şarj stansiyası səhnəsi və "Şarja qayıt" rejimi (4)

Stansiya və robotun arxasındakı **şarj quyruğu** `smars-charger` CAD-indəndir: gövdə, qapaq,
plunjerlər, mikroaçar, LED-lər və mis lent. Səhnə stansiyanın real ölçüləri ilə qurulub: qara xətt,
T zolağı, huni, boğaz və dayaq divarı.

* Rejim 4 **firmware-in özünün** (`smars-charger/firmware/smars_dock.h`) JS köçürməsidir, eyni
  vəziyyətlər və vaxtlarla: xətt axtarır → izləyir → T-də dayanır → 180° fırlanır → tuşlanır → geri
  gedir → huni quyruğu mərkəzləyir → plunjerlər lentə toxunur və mikroaçar basılır (DET=1) →
  **ŞARJ OLUNUR** → **DOLDU**. Dönə bilməsə geri çəkilib yenidən cəhd edir (3 dəfəyə qədər).
* Stansiyada yaşıl LED yanır, panel və HUD-da ⚡ görünür.
* **Avtomatik qayıdış:** rejim 1–3-də batareya `Avtomatik qayıdış həddi`-ndən (default 25%) aşağı
  düşəndə robot özü rejim 4-ə keçir.
* HUD-dakı 🔋 sürgüsü ilə batareyanı istənilən faizə qoymaq olar, məsələn 20%: qayıdışı dərhal
  görmək üçün.
* **Zamanı sürətləndirmə:** stansiya səhnəsində yalnız batareya sürətlənir, robotun hərəkəti yox:
  boşalma ×10, şarj ×40 ("Batareya / şarj" ayarları). Digər səhnələrdə batareya real tempdə boşalır.
* Rejim 4 IR sensorsuz konfiqurasiyada (B) və stansiyası olmayan səhnələrdə 409 qaytarır.

Konfiqurasiyalar:
* **A:** TCRT5000 ×3 + kürək + HC-SR04.
* **B:** kürək + HC-SR04, IR sensoru yoxdur. Bu konfiqurasiyada line following olmur (409).

Kamera rejimləri: izlə, arxadan, yuxarıdan, sensor gözü. Ayarlar və fərdiləşdirmə brauzerin
`localStorage`-ında saxlanılır.

Modelləri CAD-dən yenidən yaratmaq üçün (`cad-tools/`):

```bash
pip install -r cad-tools/requirements.txt
python cad-tools/extract_3mf.py /yol/SMARS.3mf
# (make_combo3.py, make_kurek4.py — kürək hissələri; make_charger.py — şarj stansiyası), sonra:
python cad-tools/export_web_models.py public/models
```

## Fayllar

| Fayl | Nə üçündür |
|---|---|
| `server.js` | HTTP + WebSocket relay, robot siyahısı, profillər (asılılıq: yalnız `ws`) |
| `public/index.html`, `app.css`, `app.js` | Sayt (build addımı yoxdur, vanilla JS SPA) |
| `railway.json` | Railway: start əmri, `/healthz` healthcheck, restart siyasəti |
| `tools/sim-robot.js` | Virtual SMARS robot(lar): real robotsuz sınaq üçün |
| `tools/smoke-test.js` | `npm test`: server + robotlar + UI üçün 78 avtomatik yoxlama (siyahı, robot parolu, token, sensorlar, lazer, ESP32 sağlamlığı, eyni ID, admin) |
| `firmware/smars_robot/smars_robot.ino` | **ESP32-S3 firmware** (Adafruit Motor Shield v2 / 74HC595): ID, nickname, parol, sensor bayraqları, SoftAP UI, cloud |
| `firmware/test/` | Firmware-in kompüterdə yoxlanması: stub Arduino/ESP32 başlıqları + protokol sınağı (`node firmware/test/check-firmware.mjs`, 37 yoxlama: avtomatik ID, lazer + IR pin ziddiyyəti, temperatur, brownout daxil) |
| `public/sim3d.js` | 3D simulyator: səhnə, fizika, sensorlar, virtual firmware |
| `public/models/` | SMARS CAD modelləri (sadələşdirilmiş) + yerləşmə məlumatı |
| `public/vendor/three/` | three.js r187 + OrbitControls (MIT, `LICENSE`); CDN yoxdur, CSP buna görə sərtdir |
| `cad-tools/` | Python CAD skriptləri: 3MF → hissələr → kürək/kaset → veb modelləri |
| `tools/dom-check.js` | (istəyə bağlı) sayt və simulyasiya səhifəsi üçün jsdom testi, 94 yoxlama. `jsdom` və `@napi-rs/canvas` tələb edir |
| `tools/sim-check.mjs` | (istəyə bağlı) simulyatorun headless davranış testi, 45 yoxlama: sürmə, toqquşma, line following, maneədən qaçma, arena, şarj stansiyası (dok, huni, şarj, avtomatik qayıdış). `@napi-rs/canvas` tələb edir |

## Railway-ə deploy

1. Bu qovluğu GitHub repozitoriyasına yüklə. `node_modules/` və `data/` yüklənmir (`.gitignore`).
2. [railway.com](https://railway.com) → **New Project → Deploy from GitHub repo** → repozitoriyanı seç.
3. Servis → **Variables**:

   | Ad | Məcburi | Dəyər |
   |---|---|---|
   | `ROBOT_KEY` | bəli | robotların gizli açarı, **min. 12** simvol (`openssl rand -hex 16`) |
   | `UI_PASSWORD` | xeyr | **admin parolu**, min. 6 simvol: bütün robotların kilidini açır (parolu bilinməyən və ya köhnə firmware-li robot üçün). Təyin etməsən, admin girişi olmur |
   | `DATA_DIR` | tövsiyə | `/data` (4-cü addımdakı Volume ilə) |

4. **Fərdiləşdirmələr itməsin deyə:** servisə **Volume** əlavə et (mount path `/data`) və
   `DATA_DIR=/data` yaz. Volume olmasa, profillər hər redeploy-da sıfırlanır.
5. **Settings → Networking → Generate Domain**.
6. Yoxla: `https://<domen>/healthz` → `{"ok":true,"configured":true}`.

CLI ilə: `npm i -g @railway/cli && railway login && railway init && railway up && railway domain`.

Köhnə serverlə **eyni** `ROBOT_KEY` dəyərini istifadə etsən, mövcud robot dəyişiklik etmədən qoşulacaq.
Köhnə firmware parolu dəstəkləmir, ona görə belə robotu yalnız admin parolu (`UI_PASSWORD`) açır.
Yeni firmware: `firmware/smars_robot/smars_robot.ino`.

## ESP32-nin temperaturu və gərginliyi

* **Temperatur:** əlavə hardware lazım deyil, çipin daxili sensorundan oxunur (`temperatureRead()`, 2 san-dən bir).
  Bu, **çipin** temperaturudur, otağınkı deyil: adi iş zamanı ~40–60 °C. Sayt 65 °C-dən yuxarını sarı,
  80 °C-dən yuxarını qırmızı göstərir.
* **Gərginlik:** ESP32-S3 öz 3.3 V-unu əlavə hardware olmadan ölçə bilmir. Bunun rəsmi funksiyası yoxdur, ADC də
  ~3.1 V-dan yuxarını oxumur. Hardware-siz robot yalnız bunu bilir: gərginlik düşdüyü üçün yenidən başladı
  (**brownout**, məs. batareya mühərriklərin yükü altında çökür). Saytda "⚡ gərginlik düşdü" görünür,
  ümumi sayı flash-da saxlanılır.
* **Dəqiq volt istəsən:** 2 rezistor taxıb koddakı sabiti dəyiş:
  `3V3 → 100k → (ADC pin, məs. GPIO4) → 100k → GND` və `VSENSE_PIN = 4`, `VSENSE_RATIO = 2.0`.
  Batareyanı ölçmək üçün bölücünü batareyaya qoş, nisbəti dəyiş (100k/33k → 4.03).

`/status` JSON-da: `"esp":{"t":47.3,"rst":"elektrik verildi","bo":0,"bod":0,"up":1234}`; bölücü varsa `"v":3.29` də olur.

## Robotu qoşmaq (ESP32)

Hazır firmware: **`firmware/smars_robot/smars_robot.ino`**. Göndərdiyin işlək kodun üzərində qurulub, motorlar,
sensorlar, rejimlər, SoftAP UI və cloud eynidir. Kodun əvvəlində doldur:

```cpp
const char* const ROBOT_ID         = "";            // "" = avtomatik: "smars-" + MAC-ın son 6 rəqəmi
const char* const ROBOT_NICK       = "";            // saytda görünən ad, "" = "SMARS " + MAC-ın son 4 rəqəmi
const char* const CONTROL_PASSWORD = "1234abcd";    // saytdan idarə üçün parol ("" = parolsuz, tövsiyə olunmur)

const bool HAS_IR         = true;   // 3 × IR — false: line following və arena söndürülür
const bool HAS_ULTRASONIC = true;   // HC-SR04 — false: maneədən qaçma və arena söndürülür
const bool HAS_SHOVEL     = true;   // kürək (shovel) — saytda modul kimi göstərilir
const bool HAS_SERVO_ARM  = true;   // gripper + elbow — false: servo paneli görünmür
const bool HAS_LASER      = false;  // lazer (LASER_PIN = GPIO5) — true: saytda YANDIR / SÖNDÜR düyməsi
```

**Lazer GPIO5-dədir, default kodda isə 3-cü IR sensor (S3) da GPIO5-dədir.** Lazerli robotda ya `HAS_IR = false`
et, ya da `IR_PINS`-də S3-ü başqa ADC pinə köçür. İkisi birlikdə seçilsə, kod bilərəkdən kompilyasiya olunmur:
`LASER_PIN IR sensorun pini ilə eynidir (GPIO5 = S3)…`. Modul tərs işləyirsə (LOW = yanır),
`LASER_ACTIVE_HIGH = false` et. Lazer həmişə sönük başlayır. Saytdan yandırılıbsa və cloud bağlantısı kəsilirsə,
robot onu özü söndürür.

və cloud dəyərlərini (`DEFAULT_STA_SSID/PASS`, `DEFAULT_CLOUD_HOST`, `DEFAULT_CLOUD_KEY = ROBOT_KEY`).
Kitabxanalar: **WebSockets** (Markus Sattler), **ESP32Servo**; board: **esp32 by Espressif 3.x**.

Robot `wss://<domen>/ws/robot?id=<ROBOT_ID>` ünvanına `Authorization: Bearer <ROBOT_KEY>` ilə qoşulur və göndərir:

```json
{"t":"hello","fw":"2.1-hub","id":"smars-01","name":"SMARS V2.6","lock":true,"pwtag":"63333ff2c55f0422",
 "caps":{"ir":3,"us":true,"shovel":true,"servo":true,"laser":false,"battery":false,"dock":false}}
```

| Sahə | Mənası |
|---|---|
| `name` | nickname, siyahıda görünür |
| `lock` | `true` = idarə üçün parol lazımdır, `false` = parolsuz robot |
| `pwtag` | `sha256("smars-pw:<id>:<parol>")`-un ilk 8 baytı. Parol dəyişəndə köhnə sessiyalar avtomatik bağlanır; parolun özü göndərilmir |
| `caps` | sensor və modullar. Rejimlər: maneədən qaçma ← `us`; line following ← `ir`; arena ← `ir` + `us`; şarja qayıt ← `ir` + `dock`. Panellər: servo ← `servo`; lazer kartı ← `laser` |

**Parol yoxlaması:** server robota `R|gid|/auth?pw=<URL-kodlu parol>` göndərir. Robot `200` (düz), `403` (səhv)
və ya `429` qaytarır: 10 səhvdən sonra 5 dəqiqə blok. Serverdə də IP üzrə 10 dəqiqədə 6 səhv limiti var.
`/auth`-u saytdakı istifadəçi birbaşa çağıra bilməz.

* ID: hərf, rəqəm, `-`, `_`, maksimum 32 simvol. Hər robotun ID-si fərqli olmalıdır. Eyni ID ilə
  ikinci robot qoşulsa, birinci bağlantı bağlanır.
* ID göndərməyən köhnə firmware `smars-1` adı ilə qeydə alınır və yalnız admin parolu ilə açılır.
* Server hər robotdan 4 saniyədən bir `/status` soruşur ki, siyahıda rejim, məsafə və Wi-Fi görünsün.
* Saytın göndərə biləcəyi yollar: `/tank /mode /servo /laser /status /settings /set /reset`
  (`/laser?on=1|0`, cavab `"1"`/`"0"`). Wi-Fi, açar,
  reboot və zavod sıfırlaması saytdan bağlıdır.

Rejim nömrələri: `0` əl idarəsi · `1` maneədən qaçma · `2` line following · `3` arena · `4` şarja qayıt.

**Batareya və şarj (istəyə bağlı).** Robotda şarj stansiyası dəsti varsa (`smars-charger`), `/status`
JSON-a bu sahələri əlavə et. Sayt onları avtomatik göstərir: kartda 🔋, idarəetmədə batareya kartı,
"Şarja qayıt" düyməsi.

```json
{"mode":4, "status":"ŞARJ OLUNUR", "vbat":7.62, "bat":58, "chg":1, "dock":"ŞARJ OLUNUR", ...}
```

| Sahə | Mənası |
|---|---|
| `bat` | batareya, % (0–100) — `smars::Dock::batteryPercent(vbat)` |
| `vbat` | 2S paket gərginliyi, V |
| `chg` | `1` = kontaktlarda 5V var (robot stansiyada oturub, şarj gedir) |
| `dock` | dok vəziyyəti mətni — `dock.stateName()` |

`/mode?m=4` gələndə `dock.startDocking()` çağır. Firmware `bat`/`dock` göndərmirsə (köhnə
firmware), "Şarja qayıt" düyməsi göstərilmir.

## Lokal sınaq

```bash
npm install
ROBOT_KEY=test-robot-key-123 npm start                  # (istəyə bağlı: UI_PASSWORD=admin-parol)
# ikinci terminal — 3 virtual SMARS (robot parolu 1234; 2-ci robotda IR və servo yoxdur):
ROBOT_KEY=test-robot-key-123 npm run sim -- --count 3 --pw 1234
# brauzer: http://localhost:3000/robots → robotu seç → parol: 1234

npm test                                  # server yoxlamaları
node firmware/test/check-firmware.mjs     # ESP32 firmware-in kompüterdə kompilyasiyası + protokol sınağı
```

Virtual robotu Railway-dəki serverə qoşmaq:
`node tools/sim-robot.js --url wss://<domen> --key <ROBOT_KEY> --id test-01 --name Test`

## Təhlükəsizlik

* Robotlar serverə `ROBOT_KEY` ilə qoşulur.
* Hər robotu onun öz parolu qoruyur və parolu robotun özü yoxlayır. Səhv cəhdlərə iki limit var:
  * serverdə IP üzrə: 10 dəqiqədə 6 səhv → blok;
  * robotda: 10 səhv → 5 dəqiqə blok.
* Sessiya tokeni 12 saat yaşayır və yalnız bir robota aiddir. "Kilidlə" ilə dərhal ləğv olunur. Robotun
  parolu dəyişəndə (`pwtag`) bütün köhnə sessiyalar bağlanır.
* İdarə əmrləri, fərdiləşdirmə və silmə kilidi açılmamış robota rədd edilir (401). Siyahı isə açıqdır.
* Sorğu sürəti limiti, icazəli yollar siyahısı, query simvol yoxlaması, sərt CSP
  (`script-src 'self'`, inline JS yoxdur).
* **Ölü-adam dayanması:**
  * əl rejimində düymə basılı olduqca əmr 150 ms-dən bir təkrarlanır;
  * robot 0.7 san ərzində əmr almasa dayanır;
  * tab gizlənəndə və ya pəncərə fokusu itəndə sayt STOP göndərir.

## Problemlər

| Əlamət | Həll |
|---|---|
| "Server tənzimlənməyib" | `ROBOT_KEY` (≥12) Variables-də yoxdur |
| "Parol yanlışdır" | Parol ESP32 kodundakı `CONTROL_PASSWORD`-dur (böyük-kiçik hərf fərqlidir) |
| "Bu robotun firmware-i parolu dəstəkləmir" | Köhnə firmware: `firmware/smars_robot` yüklə və ya admin parolu (`UI_PASSWORD`) ilə aç |
| Line following / arena düyməsi yoxdur | Robot kodunda `HAS_IR = false` (və ya HC-SR04 yoxdur). Sensoru taxıb `true` et |
| Robot siyahıda görünmür | Wi-Fi 2.4 GHz olmalıdır; host-a `https://` yazma; açar eyni olmalıdır; Railway → Logs-da `[robot] RED` axtar |
| İki robot qoşulub, siyahıda gah biri, gah digəri görünür | Robotların **ID-si eynidir**. Köhnə firmware ID göndərmir (hamısı `smars-1`), yeni kodda isə `ROBOT_ID` eyni qala bilər. Server artıq robotları bir-birinə qarşı atmır: ikincisini `<id>-xxxx` kimi göstərir və ⚠ yazır. Həll: `ROBOT_ID = ""` (MAC-dan avtomatik) və ya hər robota fərqli ID. Robotlar səhifəsində **🔧 Diaqnostika** hər robotun ID/MAC-ını və qopma səbəblərini göstərir; server instansiyası səhifəni yeniləyəndə dəyişirsə, Railway-də Replicas = 1 et |
| Fərdiləşdirmə redeploy-dan sonra itir | Volume + `DATA_DIR=/data` |
| "Rejim dəyişmədi: bu robotda söndürülüb" | Həmin rejim Fərdiləşdirmə tabında bağlıdır |
| Deploy uğursuz | Railway → Deployments → Logs. Node ≥ 18 lazımdır (Railpack özü seçir) |
