/*
 * ============================================================
 *  ESP32-S3 + Adafruit Motor Shield v2 (74HC595) — TANK ROBOT  (SMARS Hub versiyası)
 *  M1 = Sol tırtıl, M2 = Sağ tırtıl
 *  HC-SR04 (ön) + 3 ədəd IR sensor (analog çıxış, yerə baxır)
 *  WiFi SoftAP + Web UI  +  Railway cloud (WebSocket)
 *
 *  MODLAR:
 *    0 = ƏL İDARƏSİ
 *    1 = MANEƏDƏN QAÇMA  (median süzgəc + ardıcıl təsdiq)          — HC-SR04 lazımdır
 *    2 = LINE FOLLOWING  (3 IR sensor, PD idarəsi)                  — IR lazımdır
 *    3 = ARENA           (kub tap → qara xəttə qədər it → geri qayıt) — IR + HC-SR04 lazımdır
 *
 *  SMARS HUB (YENİ):
 *   - Robot saytda öz ID-si və NICKNAME-i ilə görünür (ROBOT_ID / ROBOT_NICK).
 *   - Robotlar siyahısı hamıya açıqdır, amma robotu İDARƏ ETMƏK üçün parol lazımdır.
 *     Parol BU KODDADIR (CONTROL_PASSWORD): server parolu robota göndərir (/auth),
 *     yoxlamanı robotun özü edir. Server parolu saxlamır.
 *   - Robot qoşulan kimi hansı sensor/modullarının olduğunu (HAS_IR, HAS_ULTRASONIC,
 *     HAS_SHOVEL, HAS_SERVO_ARM) serverə göndərir. Məsələn HAS_IR = false olarsa saytda
 *     line following və arena düymələri görünmür, robot da bu rejimləri qəbul etmir (409).
 *
 *  AYARLAR:
 *   - Bütün parametrlər Web UI-dakı "AYARLAR" bölməsindən dəyişir.
 *   - Dəyişikliklər ESP32-nin flash yaddaşında (NVS) saxlanır:
 *     elektrik kəsilsə / reset olsa belə ayarlar qalır.
 *   - Zavod ayarları: BOOT düyməsini (GPIO0) 5 saniyə basılı saxla
 *     (robot işləyərkən) və ya UI-dakı "Zavod sıfırlaması" düyməsi.
 *
 *  CLOUD (Railway):
 *   - Robot ev Wi-Fi / telefon hotspot-una (2.4 GHz) qoşulur və Railway-dəki
 *     serverə WSS (WebSocket + TLS) ilə ÖZÜ qoşulur → router-də port açmaq lazım deyil.
 *   - Şəbəkə kodu AYRI FreeRTOS task-da (core 0) işləyir: internet/TLS gecikməsi
 *     motor və sensor dövrəsini bloklamır.
 *   - Cloud-dan sürərkən əlaqə kəsilsə / əmr 0.7 san gəlməsə robot DAYANIR.
 *   - SoftAP (lokal UI) həmişə işləyir — internet olmayanda da robotu idarə edə bilərsən.
 *   - Cloud-dan YALNIZ idarəetmə və ayarlar əlçatandır; Wi-Fi/açar/zavod sıfırlaması
 *     yalnız lokal (SoftAP) UI-dan dəyişir.
 *
 *  KİTABXANALAR (Library Manager): "WebSockets" (Markus Sattler / Links2004),
 *   "ESP32Servo". Board paketi: esp32 by Espressif 3.x (3.0.4 və ya yuxarı).
 *
 *  74HC595 Bit xəritəsi:
 *  Bit 2: M1_A  |  Bit 3: M1_B
 *  Bit 1: M2_A  |  Bit 4: M2_B
 * ============================================================
 */

#include <WiFi.h>
#include <WebServer.h>
#include <ESP32Servo.h>
#include <Preferences.h>
#include <WebSocketsClient.h>      // Library Manager: "WebSockets" by Markus Sattler
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/queue.h>
#include "mbedtls/sha256.h"        // ESP32 core-un içindədir (parol barmaq izi üçün)
#include "esp_system.h"            // esp_reset_reason(): son yenidən başlamanın səbəbi (brownout = gərginlik düşməsi)

// ================= ROBOTUN KİMLİYİ (SMARS Hub saytı) =================
// ID: hər robotda FƏRQLİ olmalıdır (yalnız hərf, rəqəm, "-" və "_", maks. 32 simvol).
//   "" (boş) = AVTOMATİK: "smars-" + ESP32-nin MAC ünvanının son 6 rəqəmi (məs. smars-3fa2c1).
//   Boş saxlasan, EYNİ kodu istənilən sayda robota yükləyə bilərsən — ID-lər özü fərqli olur.
const char* const ROBOT_ID         = "";
// Saytdakı robotlar siyahısında görünən ad (NickName), maks. 40 simvol.
//   "" (boş) = avtomatik: "SMARS " + MAC-ın son 4 rəqəmi.
const char* const ROBOT_NICK       = "";            // məs. "Kürək SMARS" 
// Saytdan bu robotu idarə etmək üçün parol (maks. 64 simvol). "" = parolsuz (TÖVSİYƏ OLUNMUR:
// onda saytı açan hər kəs robotu idarə edə bilər).
const char* const CONTROL_PASSWORD = "1234abcd";

// ================= QOŞULU SENSOR VƏ MODULLAR (öz robotuna uyğun true / false et) =================
const bool HAS_IR         = true;   // 3 × IR (TCRT5000)   — false: line following və arena söndürülür
const bool HAS_ULTRASONIC = true;   // HC-SR04             — false: maneədən qaçma və arena söndürülür
const bool HAS_SHOVEL     = true;   // kürək (shovel)      — saytda robotun modulu kimi göstərilir
const bool HAS_SERVO_ARM  = true;   // gripper + elbow servoları — false: servo paneli görünmür
const bool HAS_LASER      = false;  // lazer modulu (LASER_PIN-də) — true: saytda lazer ON/OFF düyməsi çıxır
// DİQQƏT: default kodda 3-cü IR sensor (S3) də GPIO5-dədir. Lazer GPIO5-dədirsə ya HAS_IR = false et,
// ya da IR_PINS-də S3-ü başqa ADC pinə köçür — əks halda kod kompilyasiya olunmayacaq (aşağıdakı yoxlama).
static constexpr int  LASER_PIN         = 5;      // lazerin qoşulduğu GPIO
static constexpr bool LASER_ACTIVE_HIGH = true;   // true: HIGH = yanır (modul/tranzistor tərsdirsə false et)

// ================= ESP32 SAĞLAMLIĞI (temperatur / gərginlik) =================
// Temperatur: çipin DAXİLİ sensoru — əlavə hardware lazım deyil (çipin öz temperaturudur, otaqdan ~10-20 °C isti).
// Gərginlik: ESP32-S3 öz 3.3V-unu əlavə hardware olmadan ölçə bilmir. Hardware-siz robot yalnız
//   "gərginlik düşdüyü üçün yenidən başladım" (brownout) hadisəsini bilir — bu da saytda göstərilir.
//   Dəqiq volt istəsən: 3V3 → 100k → (ADC pin) → 100k → GND bölücüsü taxıb VSENSE_PIN-i yaz (məs. 4).
//   Batareyanı ölçmək üçün bölücünü batareyaya qoş və VSENSE_RATIO-nu dəyiş (100k/33k → 4.03).
static constexpr int   VSENSE_PIN   = -1;     // -1 = gərginlik ölçülmür (default, hardware yoxdur)
static constexpr float VSENSE_RATIO = 2.0f;   // (R1 + R2) / R2 — 100k/100k = 2.0

// ================= WIFI (SOFTAP) — DEFAULT dəyərlər =================
// Faktiki SSID/şifrə flash-da saxlanır və UI-dan dəyişir.
const char* const DEFAULT_AP_SSID = "SMARS V2.6";
const char* const DEFAULT_AP_PASS = "act10192780";

// ================= CLOUD (Railway) — DEFAULT dəyərlər =================
// İstəsən bunları burada doldur — robot ilk açılışdan cloud-a qoşulacaq.
// (Sonradan UI-dakı "Cloud" kartından dəyişsən, UI-dan saxlanan dəyər üstün olur.)
const char* const DEFAULT_STA_SSID   = "actat --> (2.4G)";   // ev Wi-Fi / telefon hotspot adı (2.4 GHz olmalıdır!)
const char* const DEFAULT_STA_PASS   = "act10192780";   // həmin Wi-Fi-ın şifrəsi
const char* const DEFAULT_CLOUD_HOST = "smarshub-production.up.railway.app";   // məs: "tank-robot-production.up.railway.app"  (https:// YAZMA)
const char* const DEFAULT_CLOUD_KEY  = "aydinaydinaydinaydin";   // Railway-dəki ROBOT_KEY ilə EYNİ olmalıdır

static const uint16_t            CLOUD_PORT      = 443;
static const char* const         CLOUD_PATH      = "/ws/robot";
static const unsigned long       CLOUD_DEADMAN_MS = 700;   // cloud-dan sürərkən bu müddət əmr gəlməsə → dayan
static const char* const         FW_VERSION      = "2.1-hub";

// Parol cəhdləri: bu qədər səhv cəhddən sonra robot parolu müvəqqəti yoxlamır
static const uint8_t       AUTH_MAX_FAILS = 10;
static const unsigned long AUTH_BLOCK_MS  = 5UL * 60UL * 1000UL;

IPAddress AP_LOCAL_IP(192, 168, 4, 1);
IPAddress AP_GATEWAY(192, 168, 4, 1);
IPAddress AP_SUBNET(255, 255, 255, 0);

WebServer server(80);
Preferences prefs;
String apSsid;
String apPass;

// Cloud ayarları (flash-da: staSsid, staPass, cHost, cKey, cOn, cVerify)
String staSsid, staPass, cloudHost, cloudKey;
bool   cloudOn          = false;
bool   cloudVerify      = true;     // true → TLS sertifikatını yoxla (mümkündürsə)
String cloudPath;                   // "/ws/robot?id=<robotId>&hw=<MAC>"
String robotId, robotNick, hwId;    // faktiki ID / nickname / aparat kimliyi (MAC, 12 hex) — identityInit()
String pwTag;                       // parolun barmaq izi (sha256 hissəsi) — server köhnə sessiyaları bağlasın deyə

// Cloud vəziyyəti
volatile bool cloudLinked = false;  // WebSocket serverə qoşuludur (cloud task yazır, loop oxuyur)
bool   cloudTlsVerified   = false;  // true → server sertifikatı yoxlanılır
bool   cloudDriving       = false;  // əl ilə sürüş əmri cloud-dan gəlib ("ölü adam" qoruması)
unsigned long cloudDriveAt = 0;

QueueHandle_t    cloudRxQ = NULL;   // server → robot  (String*)
QueueHandle_t    cloudTxQ = NULL;   // robot → server  (String*)
WebSocketsClient cloudWs;

// ================= AVADANLIQ PİNLƏRİ (sabit) =================
static const int PIN_M1_PWM      = 17;
static const int PIN_M2_PWM      = 11;
static const int PIN_M3_PWM      = 3;
static const int PIN_M4_PWM      = 20;
static const int PIN_MOTOR_LATCH = 13;
static const int PIN_MOTOR_CLK   = 19;
static const int PIN_MOTOR_EN    = 14;   // ACTIVE LOW
static const int PIN_MOTOR_DATA  = 21;
static const int GRIPPER_SERVO   = 6;
static const int ELBOW_SERVO     = 7;
static const int ECHO_PIN        = 46;
static const int TRIG_PIN        = 10;
static const int PIN_FACTORY_BTN = 0;    // BOOT düyməsi

// IR sensorlar (ADC1). DİQQƏT: sensorları 3.3V ilə qidalandırın
static const int IR_COUNT = 3;
static constexpr int IR_PINS[IR_COUNT] = {1, 2, 5};   // S1=GPIO1, S2=GPIO2, S3=GPIO5

// Lazer və IR sensor eyni pini paylaşa bilməz — səhv konfiqurasiya kompilyasiyada dayandırılır
constexpr bool pinUsedByIr(int p) { return HAS_IR && (IR_PINS[0] == p || IR_PINS[1] == p || IR_PINS[2] == p); }
static_assert(!(HAS_LASER && pinUsedByIr(LASER_PIN)),
              "LASER_PIN IR sensorun pini ilə eynidir (GPIO5 = S3). HAS_IR = false et və ya IR_PINS-i dəyiş.");
static const float ADC_MAX = 4095.0f;

// Shift register bitləri
static const uint8_t M1_A_BIT = 2;
static const uint8_t M1_B_BIT = 3;
static const uint8_t M2_A_BIT = 1;
static const uint8_t M2_B_BIT = 4;
static const uint8_t M3_A_BIT = 5;
static const uint8_t M3_B_BIT = 7;
static const uint8_t M4_A_BIT = 0;
static const uint8_t M4_B_BIT = 6;

// PWM həlli (8 bit = 0..255 — dəyişmə)
static const int MOTOR_PWM_RES = 8;

// Daxili limitlər
static const int  DIST_BUF_MAX    = 15;     // median pəncərəsinin maksimumu
static const int  AR_SAMPLES_MAX  = 7;      // arena ölçmə sayının maksimumu
static const unsigned long SAVE_DELAY_MS   = 1500;   // ayar dəyişəndən neçə ms sonra flash-a yaz
static const unsigned long FACTORY_HOLD_MS = 5000;   // BOOT düyməsi neçə ms basılı qalmalı

// ================= ENUM-LAR =================
enum MotorDir   { FORWARD_DIR, BACKWARD_DIR, RELEASE_DIR, BRAKE_DIR };
enum RobotMode  { MODE_MANUAL = 0, MODE_AVOID = 1, MODE_LINE = 2, MODE_ARENA = 3 };
enum AvoidState { AV_FORWARD, AV_BACK, AV_TURN };
enum ArenaState { AR_SCAN_TURN, AR_SCAN_MEASURE, AR_ENGAGE, AR_BACK, AR_DONE };

enum SType : uint8_t { ST_INT, ST_FLOAT, ST_BOOL };
enum SHook : uint8_t { HK_NONE, HK_DIST, HK_IR, HK_PWM, HK_SERVO, HK_SERVOLIM };

// ================= AYAR STRUKTURU =================
// Bütün tənzimlənən parametrlər burada. İlkin dəyərlər aşağıdakı
// SETTINGS cədvəlindəki "def" sütunundan gəlir.
struct Config {
  // Ümumi
  int   tankSpeed;
  int   pwmFreq;
  // IR
  bool  irBlackHigh;
  float irThr;
  float irHyst;
  int   irSamples;
  int   irSlowMs;
  int   irFastMs;
  int   irPrintMs;
  int   irMid, irLeft, irRight;
  // HC-SR04
  int   dstIntMs;
  int   dstWin;
  int   dstTimeoutUs;
  int   dstMinCm;
  // Maneədən qaçma
  int   avObsCm;
  int   avConfirm;
  int   avBackMs;
  int   avTurnMs;
  int   avSpeed;
  int   avTurnMode;
  // Line following
  bool  lfBlack;
  float lfKp, lfKd;
  int   lfSpeed;
  int   lfSearch;
  int   lfGapMs;
  int   lfLostMs;
  bool  lfRev;
  // Arena
  int   arDrive, arTurn;
  int   arStepMs, arFullMs;
  int   arSamples, arSettle;
  int   arDetect, arContact;
  int   arSweeps;
  int   arExtraMs, arBackMin, arBackMax, arEscape;
  bool  arCw, arEdgeMid, arEdgeLeft, arEdgeRight;
  // Servo
  int   srvMin, srvMax;
  int   grpStart, elbStart;
  int   grpLo, grpHi, elbLo, elbHi;
};

Config cfg;

struct Setting {
  const char* key;     // NVS açarı (maks. 15 simvol)
  const char* label;   // UI-da görünən ad
  const char* group;   // qrup id-si
  SType       type;
  void*       ptr;     // cfg içindəki sahəyə göstərici
  float       def, mn, mx, step;
  SHook       hook;    // dəyişəndə çağırılan əməliyyat
};

struct GroupInfo { const char* id; const char* title; };

const GroupInfo GROUPS[] = {
  {"gen", "Ümumi"},
  {"ir",  "IR sensorlar"},
  {"dst", "HC-SR04 məsafə"},
  {"avd", "Maneədən qaçma"},
  {"lf",  "Line following"},
  {"arn", "Arena (kub itələmə)"},
  {"srv", "Servo"}
};
static const int N_GROUPS = sizeof(GROUPS) / sizeof(GROUPS[0]);

#define S_INT(K, L, G, F, D, MN, MX, ST, H)  { K, L, G, ST_INT,   &cfg.F, (float)(D), (float)(MN), (float)(MX), (float)(ST), H }
#define S_FLT(K, L, G, F, D, MN, MX, ST, H)  { K, L, G, ST_FLOAT, &cfg.F, (float)(D), (float)(MN), (float)(MX), (float)(ST), H }
#define S_BOOL(K, L, G, F, D, H)             { K, L, G, ST_BOOL,  &cfg.F, (float)(D), 0.0f, 1.0f, 1.0f, H }

const Setting SETTINGS[] = {
  // ---------- Ümumi ----------
  S_INT ("tankSpd",   "Əl idarəsi sürəti (0-255)",                   "gen", tankSpeed,   180, 0, 255, 5, HK_NONE),
  S_INT ("pwmFreq",   "Motor PWM tezliyi (Hz)",                      "gen", pwmFreq,    1500, 100, 20000, 100, HK_PWM),

  // ---------- IR sensorlar ----------
  S_BOOL("irBlkHigh", "Qara səth = YÜKSƏK siqnal (söndür: qara = aşağı)", "ir", irBlackHigh, 0, HK_NONE),
  S_FLT ("irThr",     "AĞ/QARA sərhəd həddi (%)",                    "ir",  irThr,       50, 5, 95, 1, HK_NONE),
  S_FLT ("irHyst",    "Histerezis ± (%)",                            "ir",  irHyst,       5, 0, 40, 0.5, HK_NONE),
  S_INT ("irSamples", "Ortalama üçün ölçmə sayı",                    "ir",  irSamples,    8, 1, 64, 1, HK_NONE),
  S_INT ("irSlowMs",  "Oxuma intervalı - əl/maneə modu (ms)",        "ir",  irSlowMs,    50, 5, 500, 5, HK_IR),
  S_INT ("irFastMs",  "Oxuma intervalı - line/arena modu (ms)",      "ir",  irFastMs,    10, 2, 200, 1, HK_IR),
  S_INT ("irPrintMs", "Serial çıxış intervalı (ms, 0 = söndür)",     "ir",  irPrintMs,  500, 0, 10000, 100, HK_NONE),
  S_INT ("irMid",     "ORTA sensor (0=S1, 1=S2, 2=S3)",              "ir",  irMid,        0, 0, 2, 1, HK_NONE),
  S_INT ("irLeft",    "SOL sensor (0=S1, 1=S2, 2=S3)",               "ir",  irLeft,       1, 0, 2, 1, HK_NONE),
  S_INT ("irRight",   "SAĞ sensor (0=S1, 1=S2, 2=S3)",               "ir",  irRight,      2, 0, 2, 1, HK_NONE),

  // ---------- HC-SR04 ----------
  S_INT ("dstIntMs",  "Ölçmələr arası interval (ms)",                "dst", dstIntMs,    50, 20, 500, 5, HK_NONE),
  S_INT ("dstWin",    "Median pəncərəsi (ölçmə sayı)",               "dst", dstWin,       5, 1, 15, 1, HK_DIST),
  S_INT ("dstTimeout","Exo gözləmə limiti (µs)",                     "dst", dstTimeoutUs, 25000, 3000, 40000, 1000, HK_NONE),
  S_INT ("dstMinCm",  "Minimum etibarlı məsafə (sm)",                "dst", dstMinCm,     2, 0, 20, 1, HK_NONE),

  // ---------- Maneədən qaçma ----------
  S_INT ("avObsCm",   "Maneə məsafəsi (sm)",                         "avd", avObsCm,     15, 3, 200, 1, HK_NONE),
  S_INT ("avConfirm", "Təsdiq üçün ardıcıl ölçmə sayı",              "avd", avConfirm,    3, 1, 15, 1, HK_NONE),
  S_INT ("avBackMs",  "Geri getmə müddəti (ms)",                     "avd", avBackMs,   600, 0, 5000, 50, HK_NONE),
  S_INT ("avTurnMs",  "Dönmə müddəti (ms)",                          "avd", avTurnMs,   500, 0, 5000, 50, HK_NONE),
  S_INT ("avSpeed",   "Sürət",                                       "avd", avSpeed,    180, 0, 255, 5, HK_NONE),
  S_INT ("avTurnMode","Dönmə tərəfi (0=təsadüfi, 1=sola, 2=sağa)",   "avd", avTurnMode,   0, 0, 2, 1, HK_NONE),

  // ---------- Line following ----------
  S_BOOL("lfBlack",   "Xətt QARADIR (söndür: ağ xətt, qara zəmin)",  "lf",  lfBlack,     1, HK_NONE),
  S_FLT ("lfKp",      "Proporsional əmsal (Kp)",                     "lf",  lfKp,       50, 0, 300, 1, HK_NONE),
  S_FLT ("lfKd",      "Diferensial əmsal (Kd)",                      "lf",  lfKd,       30, 0, 300, 1, HK_NONE),
  S_INT ("lfSpeed",   "Baza sürət",                                  "lf",  lfSpeed,   180, 0, 255, 5, HK_NONE),
  S_INT ("lfSearch",  "Xətt axtarış sürəti (yerində dönmə)",         "lf",  lfSearch,  150, 0, 255, 5, HK_NONE),
  S_INT ("lfGapMs",   "Boşluq tolerantlığı (ms)",                    "lf",  lfGapMs,    40, 0, 1000, 5, HK_NONE),
  S_INT ("lfLostMs",  "Xətt itəndə dayanma vaxtı (ms)",              "lf",  lfLostMs, 2500, 200, 20000, 100, HK_NONE),
  S_BOOL("lfRev",     "Tırtıl geri fırlana bilsin (kəskin dönüşlər)","lf",  lfRev,       1, HK_NONE),

  // ---------- Arena ----------
  S_INT ("arDrive",   "İtələmə / yaxınlaşma sürəti",                 "arn", arDrive,    200, 0, 255, 5, HK_NONE),
  S_INT ("arTurn",    "Axtarış dönmə sürəti",                        "arn", arTurn,     170, 0, 255, 5, HK_NONE),
  S_INT ("arStepMs",  "Axtarış addımı - dönmə müddəti (ms)",         "arn", arStepMs,   100, 20, 1000, 10, HK_NONE),
  S_INT ("arFullMs",  "360° dönmə vaxtı (ms) - KALİBRƏ ET",          "arn", arFullMs,  3000, 500, 20000, 100, HK_NONE),
  S_INT ("arSamples", "Hər addımda ölçmə sayı",                      "arn", arSamples,    3, 1, 7, 1, HK_NONE),
  S_INT ("arSettle",  "Dayandıqdan sonra gözləmə (ms)",              "arn", arSettle,    50, 0, 1000, 10, HK_NONE),
  S_INT ("arDetect",  "Kub aşkarlama məsafəsi (sm)",                 "arn", arDetect,    35, 5, 200, 1, HK_NONE),
  S_INT ("arContact", "İTƏLƏYİR statusu məsafəsi (sm)",              "arn", arContact,   10, 1, 50, 1, HK_NONE),
  S_INT ("arSweeps",  "Maks. tam fırlanma sayı (kub tapılmasa bitir)","arn", arSweeps,    2, 1, 20, 1, HK_NONE),
  S_INT ("arExtraMs", "Xətt görünəndən sonra əlavə itələmə (ms)",    "arn", arExtraMs,    0, 0, 2000, 10, HK_NONE),
  S_INT ("arBackMin", "Geri çəkilmə - minimum (ms)",                 "arn", arBackMin,  250, 0, 5000, 50, HK_NONE),
  S_INT ("arBackMax", "Geri çəkilmə - maksimum (ms)",                "arn", arBackMax, 2500, 100, 20000, 100, HK_NONE),
  S_INT ("arEscape",  "Axtarışda kənara çatsa geri çəkilmə (ms)",    "arn", arEscape,   400, 0, 5000, 50, HK_NONE),
  S_BOOL("arCw",      "Saat istiqamətində axtar (söndür: əks)",      "arn", arCw,         1, HK_NONE),
  S_BOOL("arEdgeMid", "Kənar sensoru: ORTA istifadə olunsun",        "arn", arEdgeMid,    1, HK_NONE),
  S_BOOL("arEdgeLeft","Kənar sensoru: SOL istifadə olunsun",         "arn", arEdgeLeft,   1, HK_NONE),
  S_BOOL("arEdgeRight","Kənar sensoru: SAĞ istifadə olunsun",        "arn", arEdgeRight,  1, HK_NONE),

  // ---------- Servo ----------
  S_INT ("srvMin",    "Servo min impuls (µs)",                       "srv", srvMin,     500, 300, 1500, 10, HK_SERVO),
  S_INT ("srvMax",    "Servo max impuls (µs)",                       "srv", srvMax,    2400, 1500, 3000, 10, HK_SERVO),
  S_INT ("grpStart",  "Gripper başlanğıc bucağı (°)",                "srv", grpStart,    90, 0, 180, 1, HK_NONE),
  S_INT ("elbStart",  "Elbow başlanğıc bucağı (°)",                  "srv", elbStart,    90, 0, 180, 1, HK_NONE),
  S_INT ("grpLo",     "Gripper minimum limit (°)",                   "srv", grpLo,        0, 0, 180, 1, HK_SERVOLIM),
  S_INT ("grpHi",     "Gripper maksimum limit (°)",                  "srv", grpHi,      180, 0, 180, 1, HK_SERVOLIM),
  S_INT ("elbLo",     "Elbow minimum limit (°)",                     "srv", elbLo,        0, 0, 180, 1, HK_SERVOLIM),
  S_INT ("elbHi",     "Elbow maksimum limit (°)",                    "srv", elbHi,      180, 0, 180, 1, HK_SERVOLIM)
};
static const int N_SETTINGS = sizeof(SETTINGS) / sizeof(SETTINGS[0]);

bool sDirty[N_SETTINGS];               // flash-a hələ yazılmamış ayarlar
bool settingsPending = false;
unsigned long settingsLastChange = 0;

// ================= SERVO OBYEKTLƏRİ =================
Servo gripperServo;
Servo elbowServo;
int gripperAngle = 90;
int elbowAngle   = 90;

// ================= CARI VƏZIYYƏT =================
uint8_t latch_state = 0;
String  tankDir     = "STOP";

RobotMode   robotMode  = MODE_MANUAL;
const char* modeStatus = "HAZIR";

// tank_drive keşi (eyni əmri təkrar göndərməmək üçün)
int lastDrvL = 9999;
int lastDrvR = 9999;

// IR sensor nəticələri
int   irRaw[IR_COUNT]   = {0, 0, 0};
float irPct[IR_COUNT]   = {0, 0, 0};
bool  irBlack[IR_COUNT] = {false, false, false};
unsigned long lastIrRead  = 0;
unsigned long lastIrPrint = 0;
unsigned long irReadIntervalMs = 50;
bool  irNew = false;

// HC-SR04 süzgəc dəyişənləri
long  distBuf[DIST_BUF_MAX];
int   distIdx     = 0;
long  lastRawCm   = 999;
long  filtDistCm  = 999;
int   obsCount    = 0;
unsigned long lastDistMs = 0;

// Mod 1 vəziyyəti
AvoidState avState = AV_FORWARD;
unsigned long avUntil = 0;
int avTurnDir = 1;           // 1 = sağa, -1 = sola

// Mod 2 vəziyyəti
int  lfLastErr = 0;
int  lfLastDir = 1;
bool lfLost = false;
unsigned long lfLostSince = 0;

// Mod 3 vəziyyəti
ArenaState arState = AR_SCAN_TURN;
unsigned long arTimer = 0;
unsigned long arSettleUntil = 0;
unsigned long arBackMs = 0;
unsigned long arEngageStart = 0;
unsigned long arEdgeAt = 0;
long arSamp[AR_SAMPLES_MAX];
int  arCnt = 0;
int  arSweepSteps = 0;
int  arSweepsDone = 0;
int  arPushed = 0;

// Parol cəhdləri (/auth)
// Lazer
bool laserOn        = false;
bool laserFromCloud = false;    // cloud-dan yandırılıb: bağlantı kəsilsə avtomatik sönür

// ESP32 sağlamlığı
float         espTempC    = NAN;   // çipin temperaturu (°C)
float         espVolts    = NAN;   // VSENSE_PIN ilə ölçülən gərginlik (V), pin yoxdursa NAN
const char*   espRstWhy   = "";    // son yenidən başlamanın səbəbi
bool          espBrownout = false; // son başlama gərginlik düşməsi (brownout) səbəbindən olub
uint32_t      espBodCount = 0;     // ümumi brownout sayı (flash-da saxlanılır)
unsigned long espHealthAt = 0;

uint8_t       authFails      = 0;
unsigned long authBlockUntil = 0;

// ================= MODULLAR / SENSORLAR (caps) =================
// Rejim bu robotda mümkündürmü? (lazım olan sensor taxılıbmı)
bool modeSupported(int m) {
  switch (m) {
    case MODE_MANUAL: return true;
    case MODE_AVOID:  return HAS_ULTRASONIC;
    case MODE_LINE:   return HAS_IR;
    case MODE_ARENA:  return HAS_IR && HAS_ULTRASONIC;
    default:          return false;
  }
}

// Ayar qrupu bu robotda lazımdırmı? (sensor yoxdursa onun ayarları saytda göstərilmir)
bool groupEnabled(const char* g) {
  String s(g);
  if (s == "ir" || s == "lf") return HAS_IR;
  if (s == "dst" || s == "avd") return HAS_ULTRASONIC;
  if (s == "arn") return HAS_IR && HAS_ULTRASONIC;
  if (s == "srv") return HAS_SERVO_ARM;
  return true;
}

// Serverə göndərilən modul siyahısı (hello və /status içində)
String capsJson() {
  String j = "{\"ir\":";
  j += String(HAS_IR ? IR_COUNT : 0);
  j += ",\"us\":";      j += HAS_ULTRASONIC ? "true" : "false";
  j += ",\"shovel\":";  j += HAS_SHOVEL     ? "true" : "false";
  j += ",\"servo\":";   j += HAS_SERVO_ARM  ? "true" : "false";
  j += ",\"laser\":";   j += HAS_LASER      ? "true" : "false";
  j += ",\"battery\":false,\"dock\":false}";
  return j;
}

// Parolun barmaq izi: sha256("smars-pw:<ID>:<parol>")-un ilk 8 baytı (hex).
// Server bunu sessiyaları yoxlamaq üçün istifadə edir: parolu dəyişib robotu yenidən yükləsən,
// köhnə açılmış sessiyalar avtomatik bağlanır. Parolun özü göndərilmir.
String makePwTag() {
  String in = String("smars-pw:") + robotId + ":" + CONTROL_PASSWORD;
  unsigned char out[32];
  mbedtls_sha256((const unsigned char*)in.c_str(), in.length(), out, 0);
  const char* hx = "0123456789abcdef";
  String t;
  for (int i = 0; i < 8; i++) { t += hx[out[i] >> 4]; t += hx[out[i] & 15]; }
  return t;
}

// ID / nickname / MAC: ROBOT_ID boşdursa MAC-dan yaranır (hər ESP32-də fərqlidir)
void identityInit() {
  uint64_t mac = ESP.getEfuseMac();
  const char* hx = "0123456789abcdef";
  hwId = "";
  for (int i = 0; i < 6; i++) {                          // MAC baytları adi sırada: aa:bb:cc:dd:ee:ff → "aabbccddeeff"
    uint8_t b = (uint8_t)(mac >> (8 * i));
    hwId += hx[b >> 4]; hwId += hx[b & 15];
  }
  robotId = ROBOT_ID[0] ? String(ROBOT_ID) : String("smars-") + hwId.substring(6);
  if (ROBOT_NICK[0]) robotNick = ROBOT_NICK;
  else {
    String t = hwId.substring(8);
    t.toUpperCase();
    robotNick = String("SMARS ") + t;
  }
}

bool robotIdValid() {
  size_t n = robotId.length();
  if (n < 1 || n > 32) return false;
  for (size_t i = 0; i < n; i++) {
    char c = robotId.charAt(i);
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
    if (!ok) return false;
  }
  return true;
}

// ================= SHIFT REGISTER =================
void latch_tx() {
  digitalWrite(PIN_MOTOR_LATCH, LOW);
  shiftOut(PIN_MOTOR_DATA, PIN_MOTOR_CLK, MSBFIRST, latch_state);
  digitalWrite(PIN_MOTOR_LATCH, HIGH);
}

// ================= DC MOTOR İSTİQAMƏT =================
void motor_run(uint8_t A_BIT, uint8_t B_BIT, MotorDir dir) {
  latch_state &= ~((1 << A_BIT) | (1 << B_BIT));
  if (dir == FORWARD_DIR)  latch_state |= (1 << A_BIT);
  if (dir == BACKWARD_DIR) latch_state |= (1 << B_BIT);
  if (dir == BRAKE_DIR)    latch_state |= (1 << A_BIT) | (1 << B_BIT);
  latch_tx();
}

// ================= TANK DRIVE =================
// left / right: -255..+255 (mənfi = geri). M1 = sol, M2 = sağ
void tank_drive(int left, int right) {
  left  = constrain(left,  -255, 255);
  right = constrain(right, -255, 255);
  if (left == lastDrvL && right == lastDrvR) return;   // dəyişiklik yoxdur
  lastDrvL = left;
  lastDrvR = right;

  motor_run(M1_A_BIT, M1_B_BIT, left  > 0 ? FORWARD_DIR : (left  < 0 ? BACKWARD_DIR : RELEASE_DIR));
  motor_run(M2_A_BIT, M2_B_BIT, right > 0 ? FORWARD_DIR : (right < 0 ? BACKWARD_DIR : RELEASE_DIR));
  ledcWrite(PIN_M1_PWM, abs(left));
  ledcWrite(PIN_M2_PWM, abs(right));
}

void tank_forward()  { tank_drive( cfg.tankSpeed,  cfg.tankSpeed); tankDir = "FORWARD";  }
void tank_backward() { tank_drive(-cfg.tankSpeed, -cfg.tankSpeed); tankDir = "BACKWARD"; }
void tank_left()     { tank_drive(-cfg.tankSpeed,  cfg.tankSpeed); tankDir = "LEFT";     }
void tank_right()    { tank_drive( cfg.tankSpeed, -cfg.tankSpeed); tankDir = "RIGHT";    }
void tank_stop()     { tank_drive(0, 0);                           tankDir = "STOP";     }

// ================= IR SENSOR OXUMA =================
int readIrAvg(int pin) {
  int n = cfg.irSamples;
  if (n < 1) n = 1;
  long sum = 0;
  for (int i = 0; i < n; i++) sum += analogRead(pin);
  return (int)(sum / n);
}

void irUpdate() {
  if (!HAS_IR) return;                 // IR sensorlar taxılmayıb
  unsigned long now = millis();
  if (now - lastIrRead < irReadIntervalMs) return;
  lastIrRead = now;

  for (int i = 0; i < IR_COUNT; i++) {
    irRaw[i] = readIrAvg(IR_PINS[i]);
    irPct[i] = irRaw[i] * 100.0f / ADC_MAX;

    // "Qaralıq" faizi: 100 = tam qara
    float dark = cfg.irBlackHigh ? irPct[i] : (100.0f - irPct[i]);

    // Histerezisli qərar (Schmitt trigger)
    if      (dark >= cfg.irThr + cfg.irHyst) irBlack[i] = true;
    else if (dark <= cfg.irThr - cfg.irHyst) irBlack[i] = false;
  }
  irNew = true;

  if (cfg.irPrintMs > 0 && now - lastIrPrint >= (unsigned long)cfg.irPrintMs) {
    lastIrPrint = now;
    for (int i = 0; i < IR_COUNT; i++) {
      Serial.printf("S%d(GPIO%d): %5.1f%% [%4d] %s",
                    i + 1, IR_PINS[i], irPct[i], irRaw[i], irBlack[i] ? "QARA" : "AĞ");
      Serial.print(i < IR_COUNT - 1 ? "  |  " : "\n");
    }
  }
}

String irJson() {
  String s = "\"ir\":[";
  for (int i = 0; i < IR_COUNT; i++) {
    if (i) s += ",";
    s += String(irPct[i], 1);
  }
  s += "],\"blk\":[";
  for (int i = 0; i < IR_COUNT; i++) {
    if (i) s += ",";
    s += irBlack[i] ? "true" : "false";
  }
  s += "]";
  return s;
}

// Arena kənarı: seçilmiş sensorlardan hər hansı biri QARA görürsə
bool edgeDetected() {
  return (cfg.arEdgeMid   && irBlack[cfg.irMid])
      || (cfg.arEdgeLeft  && irBlack[cfg.irLeft])
      || (cfg.arEdgeRight && irBlack[cfg.irRight]);
}

// ================= HC-SR04 ÖLÇMƏ + SÜZGƏC =================
// Xam ölçmə. Etibarsız nəticə (exo yox / çox yaxın) → 999
long measureDistanceRaw() {
  if (!HAS_ULTRASONIC) return 999;     // sensor taxılmayıb
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  long dur = pulseIn(ECHO_PIN, HIGH, (unsigned long)cfg.dstTimeoutUs);
  if (dur == 0) return 999;
  long cm = dur / 58;
  if (cm < cfg.dstMinCm) return 999;
  return cm;
}

// n elementin medianı (n <= DIST_BUF_MAX)
long medianArr(const long* a, int n) {
  if (n < 1) n = 1;
  if (n > DIST_BUF_MAX) n = DIST_BUF_MAX;
  long t[DIST_BUF_MAX];
  for (int i = 0; i < n; i++) t[i] = a[i];
  for (int i = 1; i < n; i++) {                 // insertion sort
    long k = t[i];
    int j = i - 1;
    while (j >= 0 && t[j] > k) { t[j + 1] = t[j]; j--; }
    t[j + 1] = k;
  }
  return t[n / 2];
}

// Süzgəci verilən dəyərlə doldur
void distFill(long v) {
  for (int i = 0; i < DIST_BUF_MAX; i++) distBuf[i] = v;
  distIdx    = 0;
  filtDistCm = v;
  obsCount   = 0;
}

void distReset() { distFill(999); }

// Hər dstIntMs-də bir ölçür. Yeni ölçmə əlavə olunubsa true qaytarır.
bool distUpdate() {
  unsigned long now = millis();
  if (now - lastDistMs < (unsigned long)cfg.dstIntMs) return false;
  lastDistMs = now;

  lastRawCm = measureDistanceRaw();
  distBuf[distIdx] = lastRawCm;
  distIdx = (distIdx + 1) % cfg.dstWin;
  filtDistCm = medianArr(distBuf, cfg.dstWin);

  if (filtDistCm < cfg.avObsCm) { if (obsCount < 100) obsCount++; }
  else obsCount = 0;
  return true;
}

// ================= MOD 1: MANEƏDƏN QAÇMA =================
// Maneə YALNIZ aşağıdakı hallarda təsdiqlənir:
//   - son N ölçmənin MEDIAN-ı həddən kiçikdir (tək-tük səhv ölçmələr atılır)
//   - bu şərt avConfirm dəfə ARDICIL ödənib
// Hər manevrdən sonra süzgəc sıfırlanır (köhnə ölçmələr təsir etməsin).
void avoidLoop() {
  unsigned long now = millis();
  distUpdate();

  switch (avState) {
    case AV_FORWARD:
      if (obsCount >= cfg.avConfirm) {
        tank_stop();
        if      (cfg.avTurnMode == 1) avTurnDir = -1;
        else if (cfg.avTurnMode == 2) avTurnDir =  1;
        else                          avTurnDir = (random(2) == 0) ? -1 : 1;
        avState = AV_BACK;
        avUntil = now + (unsigned long)cfg.avBackMs;
        tank_drive(-cfg.avSpeed, -cfg.avSpeed);
        modeStatus = "MANEƏ! GERİ";
      } else {
        tank_drive(cfg.avSpeed, cfg.avSpeed);
        modeStatus = "İRƏLİ";
      }
      break;

    case AV_BACK:
      if (now >= avUntil) {
        avState = AV_TURN;
        avUntil = now + (unsigned long)cfg.avTurnMs;
        if (avTurnDir < 0) { tank_drive(-cfg.avSpeed,  cfg.avSpeed); modeStatus = "SOLA DÖNÜR"; }
        else               { tank_drive( cfg.avSpeed, -cfg.avSpeed); modeStatus = "SAĞA DÖNÜR"; }
      }
      break;

    case AV_TURN:
      if (now >= avUntil) {
        tank_stop();
        distReset();            // dönmə zamanı yığılan köhnə ölçmələri at
        avState = AV_FORWARD;
      }
      break;
  }
}

// ================= MOD 2: LINE FOLLOWING =================
// Sol / orta / sağ rolları UI-dan seçilir (irLeft / irMid / irRight).
// Xəta: -2 (xətt solda) ... +2 (xətt sağda)
bool onLine(int idx) { return cfg.lfBlack ? irBlack[idx] : !irBlack[idx]; }

void lineFollowLoop() {
  if (!irNew) return;           // yeni sensor məlumatı gözlə
  irNew = false;

  unsigned long now = millis();
  bool L = onLine(cfg.irLeft);
  bool M = onLine(cfg.irMid);
  bool R = onLine(cfg.irRight);
  int base = cfg.lfSpeed;

  // --- Xətt itib (000) ---
  if (!L && !M && !R) {
    if (!lfLost) { lfLost = true; lfLostSince = now; }
    unsigned long lostFor = now - lfLostSince;

    if (lostFor < (unsigned long)cfg.lfGapMs) {          // kiçik boşluq → düz davam
      tank_drive(base, base);
      modeStatus = "BOŞLUQ";
    } else if (lostFor < (unsigned long)cfg.lfLostMs) {  // son görünən tərəfə yerində dön
      if (lfLastDir < 0) tank_drive(-cfg.lfSearch,  cfg.lfSearch);
      else               tank_drive( cfg.lfSearch, -cfg.lfSearch);
      modeStatus = "XƏTT AXTARILIR";
    } else {
      tank_stop();
      modeStatus = "XƏTT İTDİ";
    }
    return;
  }
  lfLost = false;

  // --- Xəta hesabla ---
  int err;
  if      ( L && !M && !R) err = -2;   // 100
  else if ( L &&  M && !R) err = -1;   // 110
  else if (!L &&  M && !R) err =  0;   // 010
  else if (!L &&  M &&  R) err =  1;   // 011
  else if (!L && !M &&  R) err =  2;   // 001
  else if ( L &&  M &&  R) err =  0;   // 111 (kəsişmə / eni qalın xətt)
  else                     err = lfLastErr;   // 101 (qeyri-müəyyən) → əvvəlkini saxla

  if (err != 0) lfLastDir = (err < 0) ? -1 : 1;

  // --- PD ---
  int corr = (int)(cfg.lfKp * err + cfg.lfKd * (err - lfLastErr));
  lfLastErr = err;

  int lSpd = base + corr;   // err<0 (xətt solda) → sol tırtıl yavaş → sola döner
  int rSpd = base - corr;
  if (!cfg.lfRev) {
    lSpd = constrain(lSpd, 0, 255);
    rSpd = constrain(rSpd, 0, 255);
  }
  tank_drive(lSpd, rSpd);
  modeStatus = (err < 0) ? "SOLA" : (err > 0 ? "SAĞA" : "DÜZ");
}

// ================= MOD 3: ARENA (kub itələmə) =================
// Alqoritm:
//  1) "Dayan-ölç" axtarışı: kiçik addımla dön → dayan → N ölçmənin medianı.
//  2) Median arDetect-dən kiçikdirsə → kub tapıldı, DƏRHAL düz irəli sür.
//  3) Yalnız seçilmiş IR sensor QARA xətti görəndə dayan (kub kənardadır).
//  4) Getdiyi qədər geri çəkil (başlanğıc nöqtəyə, ≈ mərkəz) və axtarışa davam et.
//  Axtarış zamanı da IR yoxlanılır: kənara çatsa kiçik geri çəkilmə edir.

int arStepsPerSweep() {
  int st = cfg.arStepMs < 1 ? 1 : cfg.arStepMs;
  int n  = (cfg.arFullMs + st - 1) / st;
  return n < 1 ? 1 : n;
}

void arStartMeasure() {
  tank_stop();
  arCnt = 0;
  arSettleUntil = millis() + (unsigned long)cfg.arSettle;   // vibrasiya sönsün
  arState = AR_SCAN_MEASURE;
  modeStatus = "ÖLÇÜR";
}

void arStartTurn() {
  if (cfg.arCw) tank_drive( cfg.arTurn, -cfg.arTurn);   // saat istiqamətində
  else          tank_drive(-cfg.arTurn,  cfg.arTurn);   // əks istiqamətdə
  arTimer = millis();
  arState = AR_SCAN_TURN;
  modeStatus = "KUB AXTARIR";
}

void arStartEngage(long targetCm) {
  distFill(targetCm);             // süzgəci hədəf məsafəsi ilə başlat
  arEdgeAt = 0;
  arEngageStart = millis();
  arState = AR_ENGAGE;
  modeStatus = "YAXINLAŞIR";
}

void arStartBack(unsigned long forwardElapsedMs) {
  unsigned long lo = (unsigned long)cfg.arBackMin;
  unsigned long hi = (unsigned long)cfg.arBackMax;
  if (hi < lo) hi = lo;
  arBackMs = constrain(forwardElapsedMs, lo, hi);
  tank_drive(-cfg.arDrive, -cfg.arDrive);
  arTimer = millis();
  arState = AR_BACK;
  modeStatus = "GERİ ÇƏKİLİR";
}

void arStartDone() {
  tank_stop();
  arState = AR_DONE;
  modeStatus = (arPushed > 0) ? "TAMAMLANDI" : "KUB TAPILMADI";
}

void arenaLoop() {
  unsigned long now = millis();

  switch (arState) {

    // ---- Kiçik addım dön ----
    case AR_SCAN_TURN:
      if (edgeDetected()) { arStartBack((unsigned long)cfg.arEscape); break; }
      if (now - arTimer >= (unsigned long)cfg.arStepMs) {
        arSweepSteps++;
        arStartMeasure();
      }
      break;

    // ---- Dayan və ölç ----
    case AR_SCAN_MEASURE:
      if (edgeDetected()) { arStartBack((unsigned long)cfg.arEscape); break; }
      if ((long)(now - arSettleUntil) < 0) break;          // hələ sakitləşir
      if (distUpdate()) {
        arSamp[arCnt++] = lastRawCm;
        if (arCnt >= cfg.arSamples) {
          long m = medianArr(arSamp, cfg.arSamples);

          if (m < cfg.arDetect) {
            arStartEngage(m);                              // kub görünən kimi dərhal it
          } else {
            if (arSweepSteps >= arStepsPerSweep()) {       // tam 360° bitdi
              arSweepSteps = 0;
              arSweepsDone++;
              if (arSweepsDone >= cfg.arSweeps) { arStartDone(); break; }
            }
            arStartTurn();
          }
        }
      }
      break;

    // ---- Düz irəli it, YALNIZ qara xəttə çatanda dayan ----
    case AR_ENGAGE: {
      distUpdate();                    // yalnız UI məsafəsi və status üçün

      if (edgeDetected()) {
        if (arEdgeAt == 0) arEdgeAt = now;
        if (now - arEdgeAt >= (unsigned long)cfg.arExtraMs) {
          arPushed++;
          arStartBack(now - arEngageStart);   // getdiyi qədər geri qayıt
          break;
        }
      } else {
        arEdgeAt = 0;
      }

      tank_drive(cfg.arDrive, cfg.arDrive);
      modeStatus = (filtDistCm <= cfg.arContact) ? "İTƏLƏYİR" : "YAXINLAŞIR";
      break;
    }

    // ---- Geri çəkil, sonra axtarışa davam et ----
    case AR_BACK:
      if (now - arTimer >= arBackMs) {
        arSweepSteps = 0;
        arSweepsDone = 0;
        arStartMeasure();
      }
      break;

    case AR_DONE:
      break;
  }
}

// ================= MOD DƏYİŞMƏ =================
void applyIrInterval() {
  bool fast = (robotMode == MODE_LINE || robotMode == MODE_ARENA);
  irReadIntervalMs = (unsigned long)(fast ? cfg.irFastMs : cfg.irSlowMs);
}

void setMode(int m) {
  tank_stop();
  m = constrain(m, 0, 3);
  if (!modeSupported(m)) m = MODE_MANUAL;   // lazım olan sensor yoxdur → əl idarəsi
  robotMode = (RobotMode)m;
  modeStatus = "HAZIR";
  applyIrInterval();

  distReset();
  avState   = AV_FORWARD;
  lfLastErr = 0; lfLastDir = 1; lfLost = false;
  arPushed = 0; arSweepSteps = 0; arSweepsDone = 0;
  if (robotMode == MODE_ARENA) arStartMeasure();
}

// ================= AYAR DƏYİŞƏNDƏ İCRA OLUNAN ƏMƏLİYYATLAR =================
void applyPwmFreq() {
  ledcChangeFrequency(PIN_M1_PWM, cfg.pwmFreq, MOTOR_PWM_RES);
  ledcChangeFrequency(PIN_M2_PWM, cfg.pwmFreq, MOTOR_PWM_RES);
  int l = lastDrvL, r = lastDrvR;              // cari sürəti yenidən tətbiq et
  if (l != 9999) { lastDrvL = 9999; lastDrvR = 9999; tank_drive(l, r); }
}

int clampAngle(int a, int lo, int hi) {
  if (lo > hi) { int t = lo; lo = hi; hi = t; }
  return constrain(a, lo, hi);
}

void applyServoCfg() {
  if (!HAS_SERVO_ARM) return;
  gripperServo.detach();
  elbowServo.detach();
  gripperServo.attach(GRIPPER_SERVO, cfg.srvMin, cfg.srvMax);
  elbowServo.attach(ELBOW_SERVO,    cfg.srvMin, cfg.srvMax);
  gripperServo.write(gripperAngle);
  elbowServo.write(elbowAngle);
}

void applyServoLimits() {
  gripperAngle = clampAngle(gripperAngle, cfg.grpLo, cfg.grpHi);
  elbowAngle   = clampAngle(elbowAngle,   cfg.elbLo, cfg.elbHi);
  if (!HAS_SERVO_ARM) return;
  gripperServo.write(gripperAngle);
  elbowServo.write(elbowAngle);
}

void settingRunHook(SHook h) {
  switch (h) {
    case HK_DIST:     distReset();        break;
    case HK_IR:       applyIrInterval();  break;
    case HK_PWM:      applyPwmFreq();     break;
    case HK_SERVO:    applyServoCfg();    break;
    case HK_SERVOLIM: applyServoLimits(); break;
    default: break;
  }
}

// ================= AYAR SİSTEMİ (RAM ⇄ FLASH) =================
float settingGet(const Setting& s) {
  switch (s.type) {
    case ST_INT:   return (float)(*(int*)s.ptr);
    case ST_FLOAT: return *(float*)s.ptr;
    default:       return *(bool*)s.ptr ? 1.0f : 0.0f;
  }
}

int settingIndex(const String& key) {
  for (int i = 0; i < N_SETTINGS; i++) {
    if (key == SETTINGS[i].key) return i;
  }
  return -1;
}

// Dəyəri limitlərə salıb RAM-da dəyiş, flash üçün işarələ, hook-u icra et.
// Faktiki saxlanan (limitə salınmış) dəyəri qaytarır.
float settingPut(int idx, float v) {
  const Setting& s = SETTINGS[idx];
  v = constrain(v, s.mn, s.mx);
  switch (s.type) {
    case ST_INT:   *(int*)s.ptr   = (int)lroundf(v); break;
    case ST_FLOAT: *(float*)s.ptr = v;               break;
    default:       *(bool*)s.ptr  = (v >= 0.5f);     break;
  }
  sDirty[idx] = true;
  settingsPending = true;
  settingsLastChange = millis();
  settingRunHook(s.hook);
  return settingGet(s);
}

// Açılışda flash-dan oxu (yoxdursa default)
void settingsLoad() {
  for (int i = 0; i < N_SETTINGS; i++) {
    const Setting& s = SETTINGS[i];
    switch (s.type) {
      case ST_INT: {
        int v = prefs.getInt(s.key, (int)s.def);
        *(int*)s.ptr = constrain(v, (int)s.mn, (int)s.mx);
        break;
      }
      case ST_FLOAT: {
        float v = prefs.getFloat(s.key, s.def);
        *(float*)s.ptr = constrain(v, s.mn, s.mx);
        break;
      }
      default:
        *(bool*)s.ptr = prefs.getBool(s.key, s.def >= 0.5f);
        break;
    }
  }
}

// Dəyişən ayarları flash-a yaz. force=false: son dəyişikliyin üstündən
// SAVE_DELAY_MS keçməyibsə gözləyir (slider çəkəndə flash-ı yormamaq üçün).
void settingsFlush(bool force) {
  if (!settingsPending) return;
  if (!force && millis() - settingsLastChange < SAVE_DELAY_MS) return;

  for (int i = 0; i < N_SETTINGS; i++) {
    if (!sDirty[i]) continue;
    const Setting& s = SETTINGS[i];
    switch (s.type) {
      case ST_INT:   prefs.putInt(s.key,   *(int*)s.ptr);   break;
      case ST_FLOAT: prefs.putFloat(s.key, *(float*)s.ptr); break;
      default:       prefs.putBool(s.key,  *(bool*)s.ptr);  break;
    }
    sDirty[i] = false;
  }
  settingsPending = false;
}

// grp = "all" → hamısı, əks halda yalnız həmin qrup
void settingsResetGroup(const String& grp) {
  for (int i = 0; i < N_SETTINGS; i++) {
    if (grp == "all" || grp == SETTINGS[i].group) settingPut(i, SETTINGS[i].def);
  }
}

// BOOT düyməsi 5 san basılı qalsa → zavod ayarları
void factoryButtonCheck() {
  static unsigned long since = 0;
  if (digitalRead(PIN_FACTORY_BTN) == LOW) {
    if (since == 0) since = millis();
    else if (millis() - since > FACTORY_HOLD_MS) {
      tank_stop();
      prefs.clear();
      delay(200);
      ESP.restart();
    }
  } else {
    since = 0;
  }
}

// ================= JSON köməkçiləri =================
String jsonEsc(const String& s) {
  String o;
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s.charAt(i);
    if (c == '"' || c == '\\') { o += '\\'; o += c; }
    else if (c == '\n' || c == '\r') { o += ' '; }
    else o += c;
  }
  return o;
}

String fmtNum(float v, SType t) {
  if (t == ST_FLOAT) return String(v, 2);
  if (t == ST_BOOL)  return String(v >= 0.5f ? 1 : 0);
  return String((int)lroundf(v));
}

// ================= HTML UI =================
const char PAGE_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="az">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<title>Tank Robot</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=Orbitron:wght@600;900&display=swap');

:root{
  --bg:#060a0f;
  --surf:#0d1520;
  --brd:#1a3040;
  --brd2:#0f2030;
  --acc:#00e5ff;
  --acc2:#00b8cc;
  --grn:#39ff14;
  --red:#ff2244;
  --ylw:#ffcc00;
  --gry:#4a6070;
  --txt:#c8e8f0;
  --danger:#ff4400;
  --srv1:#ff9f00;
  --srv2:#b44fff;
}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent;}
body{
  background:var(--bg);
  color:var(--txt);
  font-family:'Share Tech Mono',monospace;
  display:flex;flex-direction:column;align-items:center;
  padding:14px 12px 30px;gap:12px;min-height:100vh;
  background-image:
    radial-gradient(ellipse at 20% 10%, rgba(0,100,140,0.15) 0%, transparent 60%),
    radial-gradient(ellipse at 80% 80%, rgba(0,60,100,0.1) 0%, transparent 60%);
}
body::before{
  content:'';position:fixed;inset:0;pointer-events:none;z-index:999;
  background:repeating-linear-gradient(0deg,transparent,transparent 2px,rgba(0,0,0,0.08) 2px,rgba(0,0,0,0.08) 4px);
}

h1{
  font-family:'Orbitron',monospace;
  font-size:1rem;letter-spacing:4px;
  color:var(--acc);text-transform:uppercase;
  border-bottom:1px solid var(--brd);
  width:100%;text-align:center;padding-bottom:10px;
  text-shadow:0 0 20px rgba(0,229,255,0.5);
  position:relative;
}
h1::after{
  content:'';position:absolute;bottom:-1px;left:50%;transform:translateX(-50%);
  width:60px;height:2px;background:var(--acc);
  box-shadow:0 0 12px var(--acc);
}

.card{
  background:var(--surf);
  border:1px solid var(--brd);
  border-radius:10px;
  padding:14px;width:100%;max-width:360px;
  position:relative;
  box-shadow:0 4px 20px rgba(0,0,0,0.4), inset 0 1px 0 rgba(0,229,255,0.05);
}
.card::before{
  content:'';position:absolute;top:0;left:16px;right:16px;height:1px;
  background:linear-gradient(90deg,transparent,rgba(0,229,255,0.3),transparent);
}
.card h3{
  font-family:'Orbitron',monospace;
  font-size:.65rem;letter-spacing:3px;color:var(--gry);
  text-transform:uppercase;margin-bottom:12px;text-align:center;
}

/* ── MODE ── */
.mode-row{
  display:flex;align-items:center;justify-content:space-between;
  background:#060e18;border:1px solid var(--brd);
  border-radius:8px;padding:10px 14px;margin-bottom:0;
}
.mode-label{font-size:.8rem;color:var(--gry);}
.mode-val{font-family:'Orbitron',monospace;font-size:.8rem;color:var(--acc);letter-spacing:2px;}

.mode-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;}
.mbtn{
  padding:11px 6px;font-family:'Orbitron',monospace;font-size:.58rem;letter-spacing:1px;
  text-transform:uppercase;background:#060e18;border:1px solid var(--brd);border-radius:8px;
  color:var(--gry);cursor:pointer;text-align:center;transition:all .15s;
}
.mbtn.active{
  border-color:var(--acc);color:var(--acc);background:#001a2a;
  box-shadow:0 0 10px rgba(0,229,255,0.2);
}

.auto-bar{
  display:flex;justify-content:space-between;align-items:center;
  background:#040c14;border:1px solid var(--brd2);
  border-radius:6px;padding:8px 12px;margin-top:10px;
  font-size:.75rem;
}
.auto-bar .label{color:var(--gry);}
.auto-bar .val{color:var(--grn);font-family:'Orbitron',monospace;font-size:.7rem;letter-spacing:1px;}
.auto-bar .dist{color:var(--acc);font-size:.75rem;}
.auto-bar.danger .val{color:var(--danger);animation:blink .4s step-end infinite;}
@keyframes blink{0%,100%{opacity:1}50%{opacity:0.2}}

.sbar{display:flex;justify-content:space-between;font-size:.75rem;color:var(--gry);margin-bottom:12px;}
.sbar b{color:var(--acc);}

/* ── SLIDER ROWS ── */
.slrow{display:flex;align-items:center;gap:10px;margin-bottom:12px;}
.slrow label{font-size:.72rem;color:var(--gry);white-space:nowrap;letter-spacing:1px;}
.slrow span{font-size:.82rem;color:var(--acc);font-weight:bold;min-width:28px;text-align:right;}

input[type=range]{-webkit-appearance:none;flex:1;height:5px;border-radius:3px;outline:none;}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;
  border-radius:50%;box-shadow:0 0 8px currentColor,0 0 2px #fff;}

.sl-tank{
  background:linear-gradient(to right,var(--acc) 0%,var(--acc) calc(var(--v)*100%/255),
  var(--brd) calc(var(--v)*100%/255));
}
.sl-tank::-webkit-slider-thumb{background:var(--acc);color:var(--acc);}

.sl-grip{
  background:linear-gradient(to right,var(--srv1) 0%,var(--srv1) calc(var(--v)*100%/180),
  var(--brd) calc(var(--v)*100%/180));
}
.sl-grip::-webkit-slider-thumb{background:var(--srv1);color:var(--srv1);box-shadow:0 0 8px var(--srv1);}
.slrow .sv-grip{color:var(--srv1);}

.sl-elbow{
  background:linear-gradient(to right,var(--srv2) 0%,var(--srv2) calc(var(--v)*100%/180),
  var(--brd) calc(var(--v)*100%/180));
}
.sl-elbow::-webkit-slider-thumb{background:var(--srv2);color:var(--srv2);box-shadow:0 0 8px var(--srv2);}
.slrow .sv-elbow{color:var(--srv2);}

.servo-row{display:flex;align-items:center;gap:14px;margin-bottom:10px;}
.arc-wrap{display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;}
.arc-label{font-size:.65rem;color:var(--gry);letter-spacing:2px;text-transform:uppercase;}
.arc-val{font-family:'Orbitron',monospace;font-size:1rem;letter-spacing:2px;}
.arc-val.grip{color:var(--srv1);}
.arc-val.elbow{color:var(--srv2);}
.arc-bar{width:100%;height:4px;border-radius:2px;background:var(--brd);overflow:hidden;margin-top:2px;}
.arc-fill{height:100%;border-radius:2px;transition:width .15s;}
.arc-fill.grip{background:var(--srv1);box-shadow:0 0 6px var(--srv1);}
.arc-fill.elbow{background:var(--srv2);box-shadow:0 0 6px var(--srv2);}

.center-btn{
  display:block;width:100%;padding:7px 0;margin-top:4px;
  font-family:'Orbitron',monospace;font-size:.6rem;letter-spacing:3px;text-transform:uppercase;
  background:#060e18;border:1px solid var(--brd);border-radius:6px;
  color:var(--gry);cursor:pointer;text-align:center;
  transition:all .15s;
}
.center-btn:active{border-color:var(--acc);color:var(--acc);box-shadow:0 0 10px rgba(0,229,255,0.2);}
.center-btn.mt{margin-top:10px;}
.center-btn.warn{border-color:var(--danger);color:var(--danger);}

/* IR sensorlar */
.ir-row{display:flex;align-items:center;gap:10px;margin-bottom:10px;}
.ir-name{font-size:.65rem;color:var(--gry);letter-spacing:1px;min-width:62px;}
.ir-bar{flex:1;height:6px;border-radius:3px;background:var(--brd);overflow:hidden;}
.ir-fill{height:100%;width:0%;border-radius:3px;background:var(--acc);box-shadow:0 0 6px var(--acc);transition:width .2s;}
.ir-pct{font-family:'Orbitron',monospace;font-size:.78rem;color:var(--acc);min-width:58px;text-align:right;}
.ir-tag{font-family:'Orbitron',monospace;font-size:.6rem;letter-spacing:2px;padding:4px 0;border-radius:5px;
  min-width:58px;text-align:center;border:1px solid var(--brd);color:var(--gry);}
.ir-tag.white{background:#e8f6fa;color:#06222c;border-color:#e8f6fa;}
.ir-tag.black{background:#000;color:#c8e8f0;border-color:var(--gry);}

/* D-Pad */
.dpad{display:grid;grid-template-columns:repeat(3,70px);
  grid-template-rows:repeat(3,70px);gap:7px;margin:0 auto;}
.btn{
  display:flex;align-items:center;justify-content:center;border-radius:8px;
  border:1px solid var(--brd);background:#08111a;color:var(--txt);
  font-size:1.5rem;cursor:pointer;user-select:none;touch-action:manipulation;
  transition:all .1s;position:relative;overflow:hidden;
}
.btn::after{
  content:'';position:absolute;inset:0;
  background:radial-gradient(circle at center,rgba(0,229,255,0.15),transparent 70%);
  opacity:0;transition:opacity .1s;
}
.btn:active::after,.btn.on::after{opacity:1;}
.btn:active,.btn.on{
  background:#0a2030;border-color:var(--acc);color:var(--acc);
  transform:scale(.92);box-shadow:0 0 16px rgba(0,229,255,0.25),inset 0 0 10px rgba(0,229,255,0.05);
}
.btn.stop{
  border-color:var(--red);color:var(--red);
  font-family:'Orbitron',monospace;font-size:.6rem;letter-spacing:2px;font-weight:600;
}
.btn.stop:active,.btn.stop.on{
  background:#1a0008;border-color:var(--red);box-shadow:0 0 16px rgba(255,34,68,0.35);
}
.btn.empty{visibility:hidden;pointer-events:none;}

.dpad.disabled .btn{opacity:0.25;pointer-events:none;}

.foot{font-size:.62rem;color:var(--brd);margin-top:2px;letter-spacing:1px;}

/* ── AYARLAR ── */
.sect{
  width:100%;max-width:360px;display:flex;justify-content:space-between;align-items:center;
  font-family:'Orbitron',monospace;font-size:.7rem;letter-spacing:3px;color:var(--acc);
  border-bottom:1px solid var(--brd);padding-bottom:6px;margin-top:8px;
}
.sect span{font-family:'Share Tech Mono',monospace;font-size:.65rem;letter-spacing:1px;color:var(--grn);}
#settings{width:100%;max-width:360px;display:flex;flex-direction:column;gap:12px;align-items:center;}
details.card > summary{
  list-style:none;cursor:pointer;font-family:'Orbitron',monospace;font-size:.65rem;
  letter-spacing:3px;color:var(--gry);text-transform:uppercase;text-align:center;
}
details.card > summary::-webkit-details-marker{display:none;}
details.card[open] > summary{color:var(--acc);margin-bottom:14px;}
.srow{margin-bottom:14px;}
.srow.bool{display:flex;align-items:center;gap:10px;}
.shead{display:flex;align-items:center;gap:6px;margin-bottom:5px;}
.slabel{flex:1;font-size:.72rem;color:var(--txt);line-height:1.25;}
.sdef{font-size:.58rem;color:var(--gry);white-space:nowrap;}
.rst{
  background:none;border:1px solid var(--brd);border-radius:5px;color:var(--gry);
  cursor:pointer;padding:1px 7px;font-size:.85rem;flex:none;
}
.rst:active{border-color:var(--acc);color:var(--acc);}
.sctl{display:flex;align-items:center;gap:10px;}
.snum{
  width:78px;background:#060e18;border:1px solid var(--brd);border-radius:5px;color:var(--acc);
  padding:5px 6px;font-family:inherit;font-size:.8rem;text-align:right;
}
.stxt{
  width:100%;background:#060e18;border:1px solid var(--brd);border-radius:5px;color:var(--acc);
  padding:8px;font-family:inherit;font-size:.85rem;
}
.sl-set{
  background:linear-gradient(to right,var(--acc) 0%,var(--acc) var(--p,0%),var(--brd) var(--p,0%));
}
.sl-set::-webkit-slider-thumb{background:var(--acc);color:var(--acc);}
.msg{font-size:.68rem;color:var(--gry);margin-top:8px;text-align:center;min-height:1em;}

.toggle-wrap{position:relative;width:46px;height:24px;flex:none;}
.toggle-wrap input{opacity:0;width:0;height:0;}
.toggle-slider{
  position:absolute;inset:0;cursor:pointer;background:#0a1a24;border:1px solid var(--brd);
  border-radius:24px;transition:background .3s,border-color .3s;
}
.toggle-slider::before{
  content:'';position:absolute;width:16px;height:16px;left:3px;top:3px;border-radius:50%;
  background:var(--gry);transition:transform .3s,background .3s,box-shadow .3s;
}
.toggle-wrap input:checked + .toggle-slider{background:#001a2a;border-color:var(--acc);}
.toggle-wrap input:checked + .toggle-slider::before{
  transform:translateX(22px);background:var(--acc);box-shadow:0 0 8px var(--acc);
}
</style>
</head>
<body>
<h1 id="nick">⬡ TANK ROBOT</h1>

<!-- MOD SEÇİMİ -->
<div class="card">
  <h3>Sürüş Modu</h3>
  <div class="mode-row">
    <div>
      <div class="mode-label">Aktiv Mod</div>
      <div class="mode-val" id="modeLabel">ƏL İDARƏSİ</div>
    </div>
  </div>
  <div class="mode-grid">
    <button class="mbtn active" id="mb0" onclick="switchMode(0)">Əl idarəsi</button>
    <button class="mbtn" id="mb1" onclick="switchMode(1)">Maneədən qaçma</button>
    <button class="mbtn" id="mb2" onclick="switchMode(2)">Line following</button>
    <button class="mbtn" id="mb3" onclick="switchMode(3)">Arena (kub çıxar)</button>
  </div>
  <div class="auto-bar" id="autoBar" style="display:none">
    <div>
      <div class="label">VƏZIYYƏT</div>
      <div class="val" id="autoStat">—</div>
    </div>
    <div style="text-align:right">
      <div class="label">MƏSAFƏ</div>
      <div class="dist" id="autoDist">— sm</div>
    </div>
  </div>
  <div class="msg" id="capsLine"></div>
  <div class="msg" id="espLine"></div>
</div>

<!-- IR SENSORLAR -->
<div class="card" id="irCard">
  <h3>IR Sensorlar</h3>
  <div class="ir-row">
    <div class="ir-name">S1 · ORTA</div>
    <div class="ir-bar"><div class="ir-fill" id="ir0Bar"></div></div>
    <div class="ir-pct" id="ir0Pct">—</div>
    <div class="ir-tag" id="ir0Tag">—</div>
  </div>
  <div class="ir-row">
    <div class="ir-name">S2 · SOL</div>
    <div class="ir-bar"><div class="ir-fill" id="ir1Bar"></div></div>
    <div class="ir-pct" id="ir1Pct">—</div>
    <div class="ir-tag" id="ir1Tag">—</div>
  </div>
  <div class="ir-row" style="margin-bottom:0;">
    <div class="ir-name">S3 · SAĞ</div>
    <div class="ir-bar"><div class="ir-fill" id="ir2Bar"></div></div>
    <div class="ir-pct" id="ir2Pct">—</div>
    <div class="ir-tag" id="ir2Tag">—</div>
  </div>
</div>

<!-- SERVO İDARƏSİ -->
<div class="card" id="servoCard">
  <h3>Servo İdarəsi</h3>

  <div class="servo-row">
    <div class="arc-wrap">
      <div class="arc-label">Gripper</div>
      <div class="arc-val grip" id="gripVal">90°</div>
      <div class="arc-bar"><div class="arc-fill grip" id="gripBar" style="width:50%"></div></div>
    </div>
    <div style="width:1px;height:40px;background:var(--brd);"></div>
    <div class="arc-wrap">
      <div class="arc-label">Elbow</div>
      <div class="arc-val elbow" id="elbowVal">90°</div>
      <div class="arc-bar"><div class="arc-fill elbow" id="elbowBar" style="width:50%"></div></div>
    </div>
  </div>

  <div class="slrow">
    <label>GRİPPER:</label>
    <input type="range" class="sl-grip" id="gripSlider"
      min="0" max="180" value="90" style="--v:90"
      oninput="setServo('grip', this.value)">
    <span class="sv-grip" id="gripSpan">90</span>
  </div>

  <div class="slrow" style="margin-bottom:8px;">
    <label>ELBOW:</label>
    <input type="range" class="sl-elbow" id="elbowSlider"
      min="0" max="180" value="90" style="--v:90"
      oninput="setServo('elbow', this.value)">
    <span class="sv-elbow" id="elbowSpan">90</span>
  </div>

  <button class="center-btn" onclick="centerServos()">⟲ Mərkəzə Gətir (90°)</button>
</div>

<!-- LAZER (yalnız HAS_LASER = true olanda görünür) -->
<div class="card" id="laserCard" style="display:none">
  <h3>Lazer</h3>
  <div class="srow bool" style="margin-bottom:0">
    <div class="slabel">Lazer: <b id="laserTxt">SÖNÜK</b></div>
    <label class="toggle-wrap"><input type="checkbox" id="laserChk" onchange="setLaser(this.checked)"><span class="toggle-slider"></span></label>
  </div>
</div>

<!-- TANK DRIVE -->
<div class="card">
  <h3>Tank Drive — M1 + M2</h3>
  <div class="sbar">
    <div>İSTİQAMƏT: <b id="tdir">STOP</b></div>
    <div>SÜRƏT: <b id="tspd">180</b></div>
  </div>
  <div class="slrow">
    <label>SÜRƏT:</label>
    <input type="range" class="sl-tank" id="tsr" min="60" max="255" value="180"
      style="--v:180" oninput="setTankSpd(this.value)">
    <span id="tsv">180</span>
  </div>
  <div class="dpad" id="dpad">
    <div class="btn empty"></div>
    <div class="btn" id="bF"
      ontouchstart="tp('F',this)" ontouchend="tr(this)"
      onmousedown="tp('F',this)" onmouseup="tr(this)">▲</div>
    <div class="btn empty"></div>

    <div class="btn" id="bL"
      ontouchstart="tp('L',this)" ontouchend="tr(this)"
      onmousedown="tp('L',this)" onmouseup="tr(this)">◀</div>
    <div class="btn stop" id="bS"
      ontouchstart="tp('S',this)" ontouchend="trS(this)"
      onmousedown="tp('S',this)" onmouseup="trS(this)">STOP</div>
    <div class="btn" id="bR"
      ontouchstart="tp('R',this)" ontouchend="tr(this)"
      onmousedown="tp('R',this)" onmouseup="tr(this)">▶</div>

    <div class="btn empty"></div>
    <div class="btn" id="bB"
      ontouchstart="tp('B',this)" ontouchend="tr(this)"
      onmousedown="tp('B',this)" onmouseup="tr(this)">▼</div>
    <div class="btn empty"></div>
  </div>
</div>

<!-- AYARLAR -->
<div class="sect">⚙ AYARLAR <span id="svInd"></span></div>
<div id="settings"></div>

<!-- WI-FI -->
<div class="card">
  <h3>Wi-Fi (SoftAP)</h3>
  <div class="srow">
    <div class="shead"><span class="slabel">Şəbəkə adı (SSID, 1-32 simvol)</span></div>
    <input type="text" class="stxt" id="wSsid" maxlength="32">
  </div>
  <div class="srow">
    <div class="shead"><span class="slabel">Şifrə (boş = açıq şəbəkə, əks halda 8-63 simvol)</span></div>
    <input type="text" class="stxt" id="wPass" maxlength="63">
  </div>
  <button class="center-btn" onclick="saveWifi()">Yadda saxla</button>
  <button class="center-btn mt" onclick="rebootBot()">Yenidən başlat (yeni Wi-Fi tətbiq olunur)</button>
  <div class="msg" id="wMsg"></div>
</div>

<!-- CLOUD (RAILWAY) -->
<div class="card">
  <h3>Cloud (Railway)</h3>
  <div class="srow bool">
    <div class="slabel">Cloud qoşulması aktiv</div>
    <label class="toggle-wrap"><input type="checkbox" id="nOn"><span class="toggle-slider"></span></label>
  </div>
  <div class="srow">
    <div class="shead"><span class="slabel">Ev Wi-Fi adı (SSID) — boş = cloud istifadə olunmur</span></div>
    <input type="text" class="stxt" id="nSsid" maxlength="32" autocomplete="off">
  </div>
  <div class="srow">
    <div class="shead"><span class="slabel">Ev Wi-Fi şifrəsi (boş buraxsan dəyişmir)</span></div>
    <input type="password" class="stxt" id="nPass" maxlength="63" autocomplete="new-password">
  </div>
  <div class="srow bool">
    <div class="slabel">Şəbəkə şifrəsizdir (açıq Wi-Fi)</div>
    <label class="toggle-wrap"><input type="checkbox" id="nOpen"><span class="toggle-slider"></span></label>
  </div>
  <div class="srow">
    <div class="shead"><span class="slabel">Server ünvanı (məs: tank-robot.up.railway.app)</span></div>
    <input type="text" class="stxt" id="nHost" maxlength="100" autocomplete="off" autocapitalize="off">
  </div>
  <div class="srow">
    <div class="shead"><span class="slabel">Robot açarı = Railway-dəki ROBOT_KEY (boş buraxsan dəyişmir)</span></div>
    <input type="password" class="stxt" id="nKey" maxlength="64" autocomplete="new-password">
  </div>
  <div class="srow bool">
    <div class="slabel">TLS sertifikatını yoxla (qoşulma alınmasa söndür)</div>
    <label class="toggle-wrap"><input type="checkbox" id="nVer"><span class="toggle-slider"></span></label>
  </div>
  <button class="center-btn" onclick="saveNet()">Yadda saxla</button>
  <button class="center-btn mt" onclick="rebootBot('nMsg')">Yenidən başlat (tətbiq olunur)</button>
  <div class="msg" id="nMsg"></div>
  <div class="msg" id="nStat"></div>
</div>

<!-- ƏLAVƏ ƏMƏLİYYATLAR -->
<div class="card">
  <h3>Əməliyyatlar</h3>
  <button class="center-btn" onclick="resetGroup('all')">⟲ Bütün ayarları default-a qaytar</button>
  <button class="center-btn warn mt" onclick="factoryReset()">Zavod sıfırlaması (Wi-Fi daxil) + restart</button>
  <div class="msg">Robot cavab verməsə: BOOT düyməsini 5 saniyə basılı saxla.</div>
</div>

<div class="foot" id="ipshow">QOŞULUNUR...</div>


<script>
const CLOUD = false;
const api = (u)=>fetch(u);

// Slider kimi tez-tez gələn əmrləri seyrəltmək (hər açar üçün ən çox 100 ms-də bir)
const THR_T={}, THR_L={};
function sendThrottled(key,url){
  const now=Date.now(); clearTimeout(THR_T[key]);
  if(now-(THR_L[key]||0)>=100){ THR_L[key]=now; api(url).catch(()=>{}); }
  else THR_T[key]=setTimeout(()=>{ THR_L[key]=Date.now(); api(url).catch(()=>{}); },100);
}

let tLast='', tActive=null, curMode=0, lastSwitch=0;
const MODE_NAMES=['ƏL İDARƏSİ','MANEƏDƏN QAÇMA','LINE FOLLOWING','ARENA — KUB ÇIXAR'];

// ── Robotun modulları (caps): olmayan sensorun rejimləri və panelləri gizlədilir ──
function applyCaps(d){
  if(!d || !d.caps) return;
  const c=d.caps;
  if(d.nick) document.getElementById('nick').textContent='⬡ '+d.nick;
  const ok=[true, !!c.us, c.ir>0, c.ir>0 && !!c.us];
  for(let i=0;i<4;i++) document.getElementById('mb'+i).style.display = ok[i] ? '' : 'none';
  document.getElementById('irCard').style.display = c.ir>0 ? '' : 'none';
  document.getElementById('servoCard').style.display = c.servo ? '' : 'none';
  document.getElementById('laserCard').style.display = c.laser ? '' : 'none';
  const p=[];
  if(c.ir>0) p.push('IR ×'+c.ir);
  if(c.us) p.push('HC-SR04');
  if(c.shovel) p.push('Kürək');
  if(c.servo) p.push('Servo qolu');
  if(c.laser) p.push('Lazer');
  document.getElementById('capsLine').textContent='Modullar: '+(p.join(' · ')||'—');
  if(d.esp){
    const e=d.esp, el=document.getElementById('espLine');
    let s='ESP32: '+(e.t!=null ? e.t.toFixed(1)+' °C' : '— °C');
    if(e.v!=null) s+=' · '+e.v.toFixed(2)+' V';
    s+=' · son başlama: '+e.rst;
    if(e.bod>0) s+=' · gərginlik düşməsi: '+e.bod+' dəfə';
    el.textContent=s;
    el.style.color = (e.bo || (e.t!=null && e.t>=80)) ? 'var(--danger)' : (e.t!=null && e.t>=65 ? 'var(--ylw)' : '');
  }
}

// ── Lazer ────────────────────────────────
let laserBusyUntil=0;
function showLaser(on){
  document.getElementById('laserChk').checked=!!on;
  const t=document.getElementById('laserTxt'); t.textContent=on?'YANIR':'SÖNÜK'; t.style.color=on?'var(--red)':'';
}
function setLaser(on){
  laserBusyUntil=Date.now()+1200; showLaser(on);
  api('/laser?on='+(on?1:0)).then(r=>r.text()).then(t=>showLaser(t==='1')).catch(()=>{});
}

// ── Servo ────────────────────────────────
function setServo(which, val){
  val = parseInt(val);
  const pct = (val/180*100).toFixed(1)+'%';
  if(which==='grip'){
    document.getElementById('gripSpan').textContent = val;
    document.getElementById('gripVal').textContent  = val+'°';
    document.getElementById('gripBar').style.width  = pct;
    document.getElementById('gripSlider').style.setProperty('--v', val);
    sendThrottled('g','/servo?grip='+val);
  } else {
    document.getElementById('elbowSpan').textContent = val;
    document.getElementById('elbowVal').textContent  = val+'°';
    document.getElementById('elbowBar').style.width  = pct;
    document.getElementById('elbowSlider').style.setProperty('--v', val);
    sendThrottled('e','/servo?elbow='+val);
  }
}

function centerServos(){
  setServo('grip',  90);
  setServo('elbow', 90);
  document.getElementById('gripSlider').value  = 90;
  document.getElementById('elbowSlider').value = 90;
}

// ── Mod dəyişikliyi ──────────────────────
function applyModeUI(m){
  curMode = m;
  document.getElementById('modeLabel').textContent = MODE_NAMES[m];
  document.getElementById('autoBar').style.display = (m===0) ? 'none' : 'flex';
  document.getElementById('dpad').classList.toggle('disabled', m!==0);
  for(let i=0;i<4;i++) document.getElementById('mb'+i).classList.toggle('active', i===m);
  if(m!==0) document.getElementById('tdir').textContent = 'AUTO';
}
function switchMode(m){
  lastSwitch = Date.now();
  applyModeUI(m);
  tLast=''; tActive=null;
  api('/mode?m='+m).then(r=>{ if(!r.ok) applyModeUI(0); }).catch(()=>{});
}

// ── Tank sürəti ──────────────────────────
function setTankSpd(v){
  document.getElementById('tsv').textContent = v;
  document.getElementById('tsr').style.setProperty('--v', v);
  sendThrottled('s','/tank?spd='+v);
  if(BYK.tankSpd) reflect('tankSpd', parseInt(v));
}

// ── D-Pad ────────────────────────────────
let repT=null;
function stopRepeat(){ if(repT){ clearInterval(repT); repT=null; } }
function startRepeat(cmd){
  stopRepeat();
  if(!CLOUD || cmd==='S') return;
  // cloud-da robot ~700 ms əmr gəlməsə özü dayanır (təhlükəsizlik) — düymə basılı olduqca təkrar göndər
  repT=setInterval(()=>{ api('/tank?dir='+cmd).catch(()=>{}); },150);
}
function tp(cmd,el){
  if(curMode!==0) return;
  if(tActive&&tActive!==el) tActive.classList.remove('on');
  el.classList.add('on'); tActive=el;
  if(cmd===tLast) return; tLast=cmd;
  startRepeat(cmd);
  api('/tank?dir='+cmd).then(r=>r.text())
    .then(t=>document.getElementById('tdir').textContent=t).catch(()=>{});
}
function tr(el){
  if(curMode!==0) return;
  stopRepeat();
  el.classList.remove('on'); tActive=null; tLast='';
  api('/tank?dir=S').then(r=>r.text())
    .then(t=>document.getElementById('tdir').textContent=t).catch(()=>{});
}
function trS(el){ stopRepeat(); el.classList.remove('on'); tActive=null; tLast=''; }
// Düymədən kənarda buraxma, tab dəyişmə, toxunuş ləğvi və s. halda robotu dayandır
function stopAll(){
  stopRepeat();
  if(tActive){ tActive.classList.remove('on'); tActive=null; }
  if(tLast!==''){ tLast=''; api('/tank?dir=S').catch(()=>{}); }
}
window.addEventListener('mouseup',()=>stopAll());
window.addEventListener('touchend',()=>stopAll());
window.addEventListener('touchcancel',()=>stopAll());
window.addEventListener('blur',()=>stopAll());
document.addEventListener('visibilitychange',()=>{ if(document.hidden) stopAll(); });

// Klaviatura
const km={ArrowUp:'F',ArrowDown:'B',ArrowLeft:'L',ArrowRight:'R',' ':'S'};
document.addEventListener('keydown',e=>{
  if(e.target.tagName==='INPUT') return;
  if(curMode!==0||!km[e.key]) return; e.preventDefault();
  tp(km[e.key],document.getElementById('b'+km[e.key]));
});
document.addEventListener('keyup',e=>{
  if(e.target.tagName==='INPUT') return;
  if(curMode!==0||!km[e.key]||km[e.key]==='S') return;
  tr(document.getElementById('b'+km[e.key]));
});

// ── AYARLAR ──────────────────────────────
let BYK={}, TMR={};

function esc(s){
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
}
function fmt(s,v){
  return s.t==='f' ? String(parseFloat(Number(v).toFixed(2))) : String(Math.round(v));
}

function rowHTML(s){
  const id='st_'+s.k;
  if(s.t==='b'){
    return `<div class="srow bool"><div class="slabel">${esc(s.l)}</div>
      <label class="toggle-wrap"><input type="checkbox" id="${id}_c" onchange="setSet('${s.k}',this.checked?1:0)"><span class="toggle-slider"></span></label>
      <button class="rst" title="Default" onclick="resetOne('${s.k}')">↺</button></div>`;
  }
  return `<div class="srow">
    <div class="shead"><span class="slabel">${esc(s.l)}</span><span class="sdef">def ${fmt(s,s.d)}</span>
      <button class="rst" title="Default" onclick="resetOne('${s.k}')">↺</button></div>
    <div class="sctl">
      <input type="range" class="sl-set" id="${id}_r" min="${s.mn}" max="${s.mx}" step="${s.st}" oninput="onRange('${s.k}',this.value)">
      <input type="number" class="snum" id="${id}_n" min="${s.mn}" max="${s.mx}" step="${s.st}" onchange="onNum('${s.k}',this.value)">
    </div></div>`;
}

function buildSettings(d){
  BYK={};
  d.s.forEach(s=>{BYK[s.k]=s;});
  let h='';
  d.g.forEach(g=>{
    h += `<details class="card"><summary>${esc(g.t)}</summary>`;
    d.s.filter(s=>s.g===g.i).forEach(s=>{h += rowHTML(s);});
    h += `<button class="center-btn" onclick="resetGroup('${g.i}')">⟲ Bu qrupu default-a qaytar</button></details>`;
  });
  document.getElementById('settings').innerHTML = h;
  d.s.forEach(s=>reflect(s.k, s.v));
}

function refreshValues(d){
  d.s.forEach(s=>reflect(s.k, s.v));
}

// Dəyəri bütün idarə elementlərində göstər
function reflect(k, v){
  const s = BYK[k];
  if(!s) return;
  s.v = v;
  const id='st_'+k;
  const c=document.getElementById(id+'_c');
  const r=document.getElementById(id+'_r');
  const n=document.getElementById(id+'_n');
  if(c) c.checked = v>=0.5;
  if(r){
    r.value = v;
    r.style.setProperty('--p', ((v-s.mn)/(s.mx-s.mn)*100).toFixed(1)+'%');
  }
  if(n) n.value = v;
  if(k==='tankSpd'){
    document.getElementById('tsr').value = v;
    document.getElementById('tsr').style.setProperty('--v', v);
    document.getElementById('tsv').textContent = v;
    document.getElementById('tspd').textContent = v;
  }
  if(k==='grpLo'||k==='grpHi'||k==='elbLo'||k==='elbHi') applyServoLimits();
}

function applyServoLimits(){
  if(!BYK.grpLo || !BYK.elbLo) return;
  let a=BYK.grpLo.v, b=BYK.grpHi.v; if(a>b){const t=a;a=b;b=t;}
  const g=document.getElementById('gripSlider'); g.min=a; g.max=b;
  a=BYK.elbLo.v; b=BYK.elbHi.v; if(a>b){const t=a;a=b;b=t;}
  const e=document.getElementById('elbowSlider'); e.min=a; e.max=b;
}

function setSet(k,v){
  api('/set?k='+k+'&v='+encodeURIComponent(v)).then(r=>r.text()).then(t=>{
    const nv=parseFloat(t);
    if(!isNaN(nv)) reflect(k,nv);
    document.getElementById('svInd').textContent='… saxlanılır';
  }).catch(()=>{});
}
function onRange(k,val){
  const v=parseFloat(val);
  const n=document.getElementById('st_'+k+'_n'); if(n) n.value=v;
  const s=BYK[k], r=document.getElementById('st_'+k+'_r');
  if(s&&r) r.style.setProperty('--p', ((v-s.mn)/(s.mx-s.mn)*100).toFixed(1)+'%');
  clearTimeout(TMR[k]);
  TMR[k]=setTimeout(()=>setSet(k,v),200);
}
function onNum(k,val){
  const v=parseFloat(val);
  if(isNaN(v)) return;
  setSet(k,v);
}
function resetOne(k){ if(BYK[k]) setSet(k, BYK[k].d); }
function resetGroup(g){
  if(!confirm(g==='all' ? 'Bütün ayarlar default-a qaytarılsın?' : 'Bu qrupun ayarları default-a qaytarılsın?')) return;
  api('/reset?g='+g).then(()=>api('/settings')).then(r=>r.json()).then(refreshValues).catch(()=>{});
}
function factoryReset(){
  if(!confirm('Bütün ayarlar (Wi-Fi daxil) silinib robot yenidən başlayacaq. Əminsən?')) return;
  api('/factory');
  document.getElementById('wMsg').textContent='Robot yenidən başlayır. ~10 san sonra default Wi-Fi-a qoşul.';
}

let lsBusy=false;
function loadSettings(){
  if(lsBusy) return; lsBusy=true;
  api('/settings').then(r=>r.json()).then(d=>{ buildSettings(d); lsBusy=false; })
    .catch(()=>{ lsBusy=false; setTimeout(loadSettings,1500); });
}

// ── Wi-Fi ────────────────────────────────
function loadWifi(){
  api('/wifi').then(r=>r.json()).then(d=>{
    document.getElementById('wSsid').value=d.ssid;
    document.getElementById('wPass').value=d.pass;
  }).catch(()=>{});
}
function saveWifi(){
  const ss=document.getElementById('wSsid').value, pw=document.getElementById('wPass').value;
  api('/wifiset?ssid='+encodeURIComponent(ss)+'&pass='+encodeURIComponent(pw))
    .then(r=>r.text()).then(t=>{
      document.getElementById('wMsg').textContent = (t==='OK')
        ? 'Saxlandı. Tətbiq üçün "Yenidən başlat" düyməsini bas, sonra yeni şəbəkəyə qoşul.'
        : 'Xəta: '+t;
    }).catch(()=>{});
}
function rebootBot(m){
  api('/reboot');
  document.getElementById(m||'wMsg').textContent='Robot yenidən başlayır… ~10 san sonra qoşul.';
}

// ── Cloud (Railway) ──────────────────────
const CS=['Söndürülüb','Ev Wi-Fi-a qoşulur…','Wi-Fi OK, serverə qoşulur…','✓ Serverə qoşulub'];
function netStat(d){
  const m=document.getElementById('nStat'); if(!m || d.cloud===undefined) return;
  let s='Vəziyyət: '+CS[d.cloud];
  if(d.sta) s+=' · '+d.sta+' · '+d.rssi+' dBm';
  if(d.cloud>=2) s+=d.tls ? ' · TLS ✓ (sertifikat yoxlanır)' : ' · TLS şifrəli, sertifikat YOXLANMIR';
  m.textContent=s;
}
function loadNet(){
  api('/net').then(r=>r.json()).then(d=>{
    document.getElementById('nOn').checked=!!d.on;
    document.getElementById('nSsid').value=d.ssid;
    document.getElementById('nHost').value=d.host;
    document.getElementById('nVer').checked=!!d.verify;
    document.getElementById('nOpen').checked=!d.hasPass && !!d.ssid;
    document.getElementById('nPass').placeholder=d.hasPass?'(saxlanılıb)':'';
    document.getElementById('nKey').placeholder=d.hasKey?'(saxlanılıb)':'';
  }).catch(()=>{});
}
function saveNet(){
  const g=(id)=>document.getElementById(id), e=encodeURIComponent;
  let u='/netset?on='+(g('nOn').checked?1:0)+'&verify='+(g('nVer').checked?1:0)
       +'&ssid='+e(g('nSsid').value)+'&host='+e(g('nHost').value);
  if(g('nOpen').checked) u+='&nopass=1'; else if(g('nPass').value) u+='&pass='+e(g('nPass').value);
  if(g('nKey').value) u+='&key='+e(g('nKey').value);
  api(u).then(r=>r.text()).then(t=>{
    g('nMsg').textContent = (t==='OK')
      ? 'Saxlandı. Tətbiq üçün "Yenidən başlat" düyməsini bas.'
      : 'Xəta: '+t;
    if(t==='OK'){ g('nPass').value=''; g('nKey').value=''; loadNet(); }
  }).catch(()=>{});
}

// ── Status poll ──────────────────────────
let pollBusy=false;
setInterval(()=>{
  if(pollBusy) return; pollBusy=true;
  api('/status').then(r=>r.json()).then(d=>{
    if(d.mode!==undefined && d.mode!==curMode && Date.now()-lastSwitch>1500) applyModeUI(d.mode);
    applyCaps(d);

    document.getElementById('tspd').textContent = d.tankSpd;
    document.getElementById('tsr').value = d.tankSpd;
    document.getElementById('tsr').style.setProperty('--v', d.tankSpd);
    document.getElementById('tsv').textContent = d.tankSpd;

    document.getElementById('svInd').textContent = (d.sv===1) ? '✓ saxlanıldı' : '… saxlanılır';

    if(curMode===0){
      document.getElementById('tdir').textContent = d.tankDir;
    } else {
      document.getElementById('tdir').textContent = d.status||'AUTO';
      document.getElementById('autoStat').textContent = d.status||'—';
      document.getElementById('autoDist').textContent = (d.dist>=0 && d.dist<900) ? (d.dist+' sm') : '—';
      document.getElementById('autoBar').classList.toggle('danger', curMode===1 && d.dist>=0 && d.dist<25);
    }

    // IR sensorlar
    if(d.ir && d.blk){
      for(let i=0;i<3;i++){
        const p = d.ir[i];
        document.getElementById('ir'+i+'Pct').textContent = p.toFixed(1)+'%';
        document.getElementById('ir'+i+'Bar').style.width = p+'%';
        const t = document.getElementById('ir'+i+'Tag');
        t.textContent = d.blk[i] ? 'QARA' : 'AĞ';
        t.className = 'ir-tag ' + (d.blk[i] ? 'black' : 'white');
      }
    }

    if(d.laser!==undefined && Date.now()>laserBusyUntil) showLaser(d.laser===1);

    // Servo sync
    if(d.gripAngle !== undefined){
      document.getElementById('gripSlider').value = d.gripAngle;
      document.getElementById('gripSpan').textContent = d.gripAngle;
      document.getElementById('gripVal').textContent  = d.gripAngle+'°';
      document.getElementById('gripBar').style.width  = (d.gripAngle/180*100).toFixed(1)+'%';
      document.getElementById('gripSlider').style.setProperty('--v', d.gripAngle);
    }
    if(d.elbowAngle !== undefined){
      document.getElementById('elbowSlider').value = d.elbowAngle;
      document.getElementById('elbowSpan').textContent = d.elbowAngle;
      document.getElementById('elbowVal').textContent  = d.elbowAngle+'°';
      document.getElementById('elbowBar').style.width  = (d.elbowAngle/180*100).toFixed(1)+'%';
      document.getElementById('elbowSlider').style.setProperty('--v', d.elbowAngle);
    }
    netStat(d);
  }).catch(()=>{}).then(()=>{ pollBusy=false; });
}, 600);

function initialStatus(){
  api('/status').then(r=>r.json()).then(d=>{
    document.getElementById('ipshow').textContent = 'IP: '+d.ip;
    applyCaps(d);
    if(d.mode!==undefined) applyModeUI(d.mode);
  }).catch(()=>{});
}

initialStatus();
loadSettings();
loadWifi();
loadNet();
</script>
</body>
</html>
)rawliteral";

// ================= SORĞU KONTEKSTİ (lokal HTTP və ya cloud WebSocket) =================
// Eyni handler funksiyaları həm lokal HTTP-dən, həm də cloud-dan çağırılır:
// handler-lər rq.arg()/rq.send() işlədir, rq isə cari mənbəyə yönləndirir.
String qsDecode(const String& s) {
  String o;
  o.reserve(s.length());
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s.charAt(i);
    if (c == '+') { o += ' '; continue; }
    if (c == '%' && i + 2 < s.length()) {
      char h1 = s.charAt(i + 1), h2 = s.charAt(i + 2);
      int a = (h1 >= '0' && h1 <= '9') ? h1 - '0' : (h1 >= 'a' && h1 <= 'f') ? h1 - 'a' + 10 : (h1 >= 'A' && h1 <= 'F') ? h1 - 'A' + 10 : -1;
      int b = (h2 >= '0' && h2 <= '9') ? h2 - '0' : (h2 >= 'a' && h2 <= 'f') ? h2 - 'a' + 10 : (h2 >= 'A' && h2 <= 'F') ? h2 - 'A' + 10 : -1;
      if (a >= 0 && b >= 0) { o += (char)(a * 16 + b); i += 2; continue; }
    }
    o += c;
  }
  return o;
}

struct ReqCtx {
  bool   cloud = false;
  String qs;              // cloud: "k=v&k2=v2"
  int    code  = 200;
  String ctype;
  String body;

  void useHttp()  { cloud = false; }
  void useCloud(const String& q) { cloud = true; qs = q; code = 200; ctype = ""; body = ""; }

  bool hasArg(const char* n) {
    if (!cloud) return server.hasArg(n);
    String v;
    return qsFind(n, v);
  }
  String arg(const char* n) {
    if (!cloud) return server.arg(n);
    String v;
    qsFind(n, v);
    return v;
  }
  void send(int c, const char* type, const String& b) {
    if (!cloud) { server.send(c, type, b); return; }
    code = c; ctype = type; body = b;
  }
  void sendP(int c, const char* type, const char* b) {      // yalnız lokal səhifə üçün
    if (!cloud) { server.send_P(c, type, b); return; }
    code = 404; ctype = "text/plain"; body = "NO";
  }

 private:
  bool qsFind(const char* name, String& out) {
    int n = qs.length(), pos = 0;
    while (pos <= n) {
      int amp = qs.indexOf('&', pos);
      if (amp < 0) amp = n;
      int eq = qs.indexOf('=', pos);
      if (eq < 0 || eq > amp) eq = amp;
      if (qsDecode(qs.substring(pos, eq)) == name) {
        out = (eq < amp) ? qsDecode(qs.substring(eq + 1, amp)) : String("");
        return true;
      }
      if (amp >= n) break;
      pos = amp + 1;
    }
    return false;
  }
};
ReqCtx rq;

// 0 = söndürülüb, 1 = ev Wi-Fi-a qoşulur, 2 = Wi-Fi OK / serverə qoşulur, 3 = serverə qoşulub
int cloudState() {
  if (!cloudOn || staSsid.length() == 0) return 0;
  if (WiFi.status() != WL_CONNECTED) return 1;
  return cloudLinked ? 3 : 2;
}

// ================= HTTP HANDLER-LƏR =================
void handleRoot() {
  rq.sendP(200, "text/html", PAGE_HTML);
}

void handleTank() {
  if (rq.hasArg("spd")) {
    int i = settingIndex("tankSpd");
    if (i >= 0) settingPut(i, rq.arg("spd").toFloat());
  }
  if (rq.hasArg("dir") && robotMode == MODE_MANUAL) {
    String d = rq.arg("dir");
    const char* reply;
    if      (d == "F") { tank_forward();  reply = "FORWARD";  }
    else if (d == "B") { tank_backward(); reply = "BACKWARD"; }
    else if (d == "L") { tank_left();     reply = "LEFT";     }
    else if (d == "R") { tank_right();    reply = "RIGHT";    }
    else               { tank_stop();     reply = "STOP";     }
    // Cloud-dan sürüşdə "ölü adam" qoruması: əmrlər kəsilsə cloudPoll() robotu dayandırır
    cloudDriving = rq.cloud && (tankDir != "STOP");
    cloudDriveAt = millis();
    rq.send(200, "text/plain", reply);
    return;
  }
  if (rq.hasArg("dir")) { rq.send(409, "text/plain", "auto mode"); return; }   // avtomatik rejimdə əl əmri qəbul olunmur
  rq.send(200, "text/plain", "OK");
}

// /mode?m=0..3   (0=əl, 1=maneədən qaçma, 2=line following, 3=arena)
// Robotda lazım olan sensor yoxdursa → 409 (məs. HAS_IR = false olanda line following)
void handleMode() {
  if (rq.hasArg("m")) {
    int m = rq.arg("m").toInt();
    if (m < 0 || m > 3) { rq.send(400, "text/plain", "bad mode"); return; }
    if (!modeSupported(m)) { rq.send(409, "text/plain", "bu rejim ucun lazim olan sensor yoxdur"); return; }
    setMode(m);
  }
  rq.send(200, "text/plain", String((int)robotMode));
}

// ================= LAZER =================
// ================= ESP32 SAĞLAMLIĞI =================
const char* resetReasonText(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:   return "elektrik verildi";
    case ESP_RST_EXT:       return "xarici reset";
    case ESP_RST_SW:        return "proqram restartı";
    case ESP_RST_PANIC:     return "proqram xətası (panic)";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:       return "watchdog (proqram dondu)";
    case ESP_RST_DEEPSLEEP: return "dərin yuxudan oyandı";
    case ESP_RST_BROWNOUT:  return "GƏRGİNLİK DÜŞDÜ (brownout)";
    default:                return "naməlum";
  }
}

void espHealthInit() {
  esp_reset_reason_t r = esp_reset_reason();
  espRstWhy   = resetReasonText(r);
  espBrownout = (r == ESP_RST_BROWNOUT);
  espBodCount = (uint32_t)prefs.getInt("bodCnt", 0);
  if (espBrownout) prefs.putInt("bodCnt", (int)(++espBodCount));     // yalnız brownout olanda yazılır
  if (VSENSE_PIN >= 0) pinMode(VSENSE_PIN, INPUT);
}

// Hər 2 saniyədən bir ölç (temperatureRead bir neçə ms çəkir — dövrü yükləməsin)
void espHealthUpdate() {
  unsigned long now = millis();
  if (espHealthAt && now - espHealthAt < 2000) return;
  espHealthAt = now | 1;
  float t = temperatureRead();
  if (!isnan(t) && t > -40 && t < 150) espTempC = isnan(espTempC) ? t : espTempC * 0.7f + t * 0.3f;   // yumşaltma
  if (VSENSE_PIN >= 0) {
    uint32_t mv = 0;
    for (int i = 0; i < 8; i++) mv += analogReadMilliVolts(VSENSE_PIN);
    espVolts = (mv / 8.0f) / 1000.0f * VSENSE_RATIO;
  }
}

String espJson() {
  String j = "{\"t\":";
  j += isnan(espTempC) ? String("null") : String(espTempC, 1);
  if (VSENSE_PIN >= 0 && !isnan(espVolts)) { j += ",\"v\":"; j += String(espVolts, 2); }
  j += ",\"rst\":\""; j += espRstWhy;
  j += "\",\"bo\":";  j += espBrownout ? 1 : 0;
  j += ",\"bod\":";    j += (unsigned long)espBodCount;
  j += ",\"up\":";     j += (unsigned long)(millis() / 1000UL);
  j += "}";
  return j;
}

void laserSet(bool on) {
  laserOn = HAS_LASER && on;
  if (HAS_LASER) digitalWrite(LASER_PIN, (laserOn == LASER_ACTIVE_HIGH) ? HIGH : LOW);
}

// /laser?on=1 | on=0   (arqumentsiz → cari vəziyyət). Lazer yoxdursa → 409
void handleLaser() {
  if (!HAS_LASER) { rq.send(409, "text/plain", "lazer yoxdur"); return; }
  if (rq.hasArg("on")) {
    laserSet(rq.arg("on").toInt() != 0);
    laserFromCloud = rq.cloud && laserOn;
  }
  rq.send(200, "text/plain", laserOn ? "1" : "0");
}

void handleServo() {
  if (!HAS_SERVO_ARM) { rq.send(409, "text/plain", "servo yoxdur"); return; }
  if (rq.hasArg("grip")) {
    gripperAngle = clampAngle(rq.arg("grip").toInt(), cfg.grpLo, cfg.grpHi);
    gripperServo.write(gripperAngle);
  }
  if (rq.hasArg("elbow")) {
    elbowAngle = clampAngle(rq.arg("elbow").toInt(), cfg.elbLo, cfg.elbHi);
    elbowServo.write(elbowAngle);
  }
  rq.send(200, "text/plain", "OK");
}

void handleStatus() {
  bool useDist = (robotMode == MODE_AVOID || robotMode == MODE_ARENA);
  bool staUp = (WiFi.status() == WL_CONNECTED);
  String j;
  j.reserve(600);
  j = "{\"mode\":"       + String((int)robotMode)
    + ",\"tankDir\":\""  + tankDir
    + "\",\"tankSpd\":"  + cfg.tankSpeed
    + ",\"status\":\""   + String(modeStatus) + "\""
    + ",\"dist\":"       + (useDist ? filtDistCm : -1L)
    + ",\"sv\":"         + (settingsPending ? 0 : 1);
  if (HAS_SERVO_ARM) {
    j += ",\"gripAngle\":";  j += gripperAngle;
    j += ",\"elbowAngle\":"; j += elbowAngle;
  }
  if (HAS_IR) { j += ","; j += irJson(); }
  if (HAS_LASER) { j += ",\"laser\":"; j += laserOn ? 1 : 0; }
  j += ",\"esp\":";  j += espJson();
  j += ",\"nick\":\"";  j += jsonEsc(robotNick);
  j += "\",\"id\":\"";  j += robotId;
  j += "\",\"caps\":";  j += capsJson();
  j += ",\"ip\":\""       + WiFi.softAPIP().toString()
     + "\",\"cloud\":"    + cloudState()
     + ",\"tls\":"        + (cloudTlsVerified ? 1 : 0)
     + ",\"sta\":\""      + (staUp ? WiFi.localIP().toString() : String(""))
     + "\",\"rssi\":"     + (staUp ? (int)WiFi.RSSI() : 0)
     + "}";
  rq.send(200, "application/json", j);
}

// Parol müqayisəsi sabit vaxtda (cavab vaxtına görə parolu təxmin etmək olmasın)
bool ctEqual(const String& a, const String& b) {
  unsigned int la = a.length(), lb = b.length();
  unsigned int n = la > lb ? la : lb;
  unsigned int diff = la ^ lb;
  for (unsigned int i = 0; i < n; i++) {
    uint8_t x = i < la ? (uint8_t)a.charAt(i) : 0;
    uint8_t y = i < lb ? (uint8_t)b.charAt(i) : 0;
    diff |= (unsigned int)(x ^ y);
  }
  return diff == 0;
}

// /auth?pw=...  — SMARS Hub server saytdan gələn parolu bura göndərir.
// 200 = parol düzdür, 403 = səhvdir, 429 = çox səhv cəhd (müvəqqəti blok).
void handleAuth() {
  if (CONTROL_PASSWORD[0] == 0) { rq.send(200, "text/plain", "OK"); return; }    // parolsuz robot
  if (authBlockUntil != 0) {
    if ((long)(authBlockUntil - millis()) > 0) { rq.send(429, "text/plain", "LOCKED"); return; }
    authBlockUntil = 0;
  }
  if (ctEqual(rq.arg("pw"), String(CONTROL_PASSWORD))) {
    authFails = 0;
    Serial.println("[auth] saytdan giriş: parol düzdür");
    rq.send(200, "text/plain", "OK");
    return;
  }
  if (++authFails >= AUTH_MAX_FAILS) {
    authFails = 0;
    authBlockUntil = millis() + AUTH_BLOCK_MS;
    if (authBlockUntil == 0) authBlockUntil = 1;
    Serial.println("[auth] çox səhv parol — 5 dəqiqəlik blok");
  }
  rq.send(403, "text/plain", "WRONG");
}

// /settings → bütün ayarların siyahısı (UI bunu oxuyub formu özü qurur).
// Robotda olmayan sensorların ayar qrupları göndərilmir.
void handleSettings() {
  String j;
  j.reserve(12000);
  j = "{\"g\":[";
  bool first = true;
  for (int i = 0; i < N_GROUPS; i++) {
    if (!groupEnabled(GROUPS[i].id)) continue;
    if (!first) j += ",";
    first = false;
    j += "{\"i\":\""; j += GROUPS[i].id;
    j += "\",\"t\":\""; j += jsonEsc(String(GROUPS[i].title)); j += "\"}";
  }
  j += "],\"s\":[";
  first = true;
  for (int i = 0; i < N_SETTINGS; i++) {
    const Setting& s = SETTINGS[i];
    if (!groupEnabled(s.group)) continue;
    if (!first) j += ",";
    first = false;
    j += "{\"k\":\"";  j += s.key;
    j += "\",\"l\":\""; j += jsonEsc(String(s.label));
    j += "\",\"g\":\""; j += s.group;
    j += "\",\"t\":\""; j += (s.type == ST_INT ? "i" : (s.type == ST_FLOAT ? "f" : "b"));
    j += "\",\"v\":";   j += fmtNum(settingGet(s), s.type);
    j += ",\"d\":";     j += fmtNum(s.def,  s.type);
    j += ",\"mn\":";    j += fmtNum(s.mn,   s.type);
    j += ",\"mx\":";    j += fmtNum(s.mx,   s.type);
    j += ",\"st\":";    j += fmtNum(s.step, s.type);
    j += "}";
  }
  j += "]}";
  rq.send(200, "application/json", j);
}

// /set?k=KEY&v=VALUE → ayarı dəyiş (limitə salınmış dəyəri qaytarır)
void handleSet() {
  if (!rq.hasArg("k") || !rq.hasArg("v")) {
    rq.send(400, "text/plain", "ERR");
    return;
  }
  int idx = settingIndex(rq.arg("k"));
  if (idx < 0) {
    rq.send(404, "text/plain", "UNKNOWN");
    return;
  }
  float v = settingPut(idx, rq.arg("v").toFloat());
  rq.send(200, "text/plain", fmtNum(v, SETTINGS[idx].type));
}

// /reset?g=GROUP  (g yoxdursa və ya "all" → hamısı)
void handleReset() {
  String g = rq.hasArg("g") ? rq.arg("g") : String("all");
  settingsResetGroup(g);
  rq.send(200, "text/plain", "OK");
}

void handleWifiGet() {
  String j = "{\"ssid\":\"" + jsonEsc(apSsid) + "\",\"pass\":\"" + jsonEsc(apPass) + "\"}";
  rq.send(200, "application/json", j);
}

// /wifiset?ssid=..&pass=..  (restartdan sonra qüvvəyə minir)
void handleWifiSet() {
  String ss = rq.arg("ssid");
  String pw = rq.arg("pass");
  if (ss.length() < 1 || ss.length() > 32) {
    rq.send(400, "text/plain", "SSID 1-32 simvol olmalidir");
    return;
  }
  if (pw.length() != 0 && (pw.length() < 8 || pw.length() > 63)) {
    rq.send(400, "text/plain", "Sifre bos ve ya 8-63 simvol olmalidir");
    return;
  }
  prefs.putString("apSsid", ss);
  prefs.putString("apPass", pw);
  apSsid = ss;
  apPass = pw;
  rq.send(200, "text/plain", "OK");
}

// ---- Cloud ayarları (YALNIZ lokal UI) — gizli məlumatlar geri qaytarılmır
String cleanHost(String h) {
  h.trim();
  if      (h.startsWith("https://")) h.remove(0, 8);
  else if (h.startsWith("wss://"))   h.remove(0, 6);
  else if (h.startsWith("http://"))  h.remove(0, 7);
  else if (h.startsWith("ws://"))    h.remove(0, 5);
  int slash = h.indexOf('/');
  if (slash >= 0) h = h.substring(0, slash);
  return h;
}
bool validHost(const String& h) {
  if (h.length() < 1 || h.length() > 100) return false;
  for (unsigned int i = 0; i < h.length(); i++) {
    char c = h.charAt(i);
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-';
    if (!ok) return false;
  }
  return true;
}
bool validKey(const String& k) {
  if (k.length() < 12 || k.length() > 64) return false;
  for (unsigned int i = 0; i < k.length(); i++) {
    char c = k.charAt(i);
    if (c < 33 || c > 126) return false;     // boşluq və qeyri-ASCII olmaz
  }
  return true;
}

void handleNetGet() {
  String j = "{\"ssid\":\"" + jsonEsc(staSsid) + "\",\"hasPass\":" + (staPass.length() ? 1 : 0)
           + ",\"host\":\"" + jsonEsc(cloudHost) + "\",\"hasKey\":" + (cloudKey.length() ? 1 : 0)
           + ",\"on\":" + (cloudOn ? 1 : 0) + ",\"verify\":" + (cloudVerify ? 1 : 0) + "}";
  rq.send(200, "application/json", j);
}

// /netset?ssid=&pass=&nopass=1&host=&key=&on=&verify=   (hamısı ixtiyari; restartdan sonra qüvvəyə minir)
void handleNetSet() {
  String ss   = rq.hasArg("ssid") ? rq.arg("ssid") : staSsid;
  String host = rq.hasArg("host") ? cleanHost(rq.arg("host")) : cloudHost;
  String pass = staPass;
  String key  = cloudKey;
  if (rq.hasArg("nopass")) pass = "";
  else if (rq.arg("pass").length()) pass = rq.arg("pass");
  if (rq.arg("key").length()) key = rq.arg("key");
  bool on  = rq.hasArg("on")     ? (rq.arg("on").toInt()     != 0) : cloudOn;
  bool ver = rq.hasArg("verify") ? (rq.arg("verify").toInt() != 0) : cloudVerify;

  if (ss.length() > 32)                                        { rq.send(400, "text/plain", "SSID max 32 simvol"); return; }
  if (pass.length() && (pass.length() < 8 || pass.length() > 63)) { rq.send(400, "text/plain", "Wi-Fi sifresi 8-63 simvol olmalidir"); return; }
  if (host.length() && !validHost(host))                       { rq.send(400, "text/plain", "Server unvani yanlisdir (yalniz hostname)"); return; }
  if (key.length() && !validKey(key))                          { rq.send(400, "text/plain", "Acar 12-64 simvol, bosluqsuz olmalidir"); return; }
  if (on && (ss.length() == 0 || host.length() == 0 || key.length() == 0)) {
    rq.send(400, "text/plain", "Cloud ucun SSID, server ve acar lazimdir");
    return;
  }

  prefs.putString("staSsid", ss);
  prefs.putString("staPass", pass);
  prefs.putString("cHost",   host);
  prefs.putString("cKey",    key);
  prefs.putBool("cOn",       on);
  prefs.putBool("cVerify",   ver);
  staSsid = ss; staPass = pass; cloudHost = host; cloudKey = key; cloudOn = on; cloudVerify = ver;
  rq.send(200, "text/plain", "OK");
}

void handleReboot() {
  rq.send(200, "text/plain", "OK");
  settingsFlush(true);
  delay(300);
  ESP.restart();
}

void handleFactory() {
  rq.send(200, "text/plain", "OK");
  tank_stop();
  prefs.clear();
  delay(300);
  ESP.restart();
}

// ================= ROUTE CƏDVƏLİ =================
// cloudOk=false olanlar cloud-dan çağırıla bilməz (Wi-Fi/açar/restart/zavod yalnız lokal).
// /auth-u saytdakı istifadəçi birbaşa çağıra bilməz — onu yalnız server özü (parol yoxlaması üçün) göndərir.
struct HttpRoute { const char* path; void (*fn)(); bool cloudOk; };
const HttpRoute ROUTES[] = {
  {"/tank",     handleTank,     true },
  {"/mode",     handleMode,     true },
  {"/servo",    handleServo,    true },
  {"/status",   handleStatus,   true },
  {"/settings", handleSettings, true },
  {"/set",      handleSet,      true },
  {"/reset",    handleReset,    true },
  {"/laser",    handleLaser,    true },
  {"/auth",     handleAuth,     true },
  {"/wifi",     handleWifiGet,  false},
  {"/wifiset",  handleWifiSet,  false},
  {"/net",      handleNetGet,   false},
  {"/netset",   handleNetSet,   false},
  {"/reboot",   handleReboot,   false},
  {"/factory",  handleFactory,  false},
};
const int N_ROUTES = sizeof(ROUTES) / sizeof(ROUTES[0]);

const HttpRoute* findRoute(const String& path) {
  for (int i = 0; i < N_ROUTES; i++) if (path == ROUTES[i].path) return &ROUTES[i];
  return NULL;
}

// ================= CLOUD (WebSocket) =================
// Server → robot sətir formatı:   R|<id>|/yol?k=v&k2=v2
// Robot → server cavab (JSON):    {"t":"res","id":<id>,"c":<kod>,"d":<JSON və ya mətn>}
// Robot → server qoşulanda:       {"t":"hello","fw":..,"id":..,"name":..,"lock":..,"pwtag":..,"caps":{..}}

// ESP32 core-un daxili sertifikat paketi (varsa). Yoxdursa TLS yenə şifrəli işləyir, amma server yoxlanmır.
#if defined(ARDUINO_ARCH_ESP32)
extern const uint8_t rootca_crt_bundle_start[] asm("_binary_x509_crt_bundle_start") __attribute__((weak));
extern const uint8_t rootca_crt_bundle_end[]   asm("_binary_x509_crt_bundle_end")   __attribute__((weak));
#endif
static bool caBundleAvailable(const uint8_t** start, size_t* len) {
#if defined(ARDUINO_ARCH_ESP32)
  const uint8_t* s = rootca_crt_bundle_start;        // weak: simvol yoxdursa 0 olur
  const uint8_t* e = rootca_crt_bundle_end;
  if (s && e > s) {
    *start = s;
    *len   = (size_t)(e - s);
    return true;
  }
#endif
  (void)start; (void)len;
  return false;
}

// Cloud task → loop tərəfə mesaj ötür (queue-lar thread-safe)
void cloudTxPush(const String& s) {
  if (!cloudTxQ || !cloudLinked) return;
  String* p = new String(s);
  if (xQueueSend(cloudTxQ, &p, 0) != pdTRUE) delete p;
}

// Serverə özünü tanıt: ID, nickname, parol var/yox, parolun barmaq izi, modullar
String helloJson() {
  String h = "{\"t\":\"hello\",\"fw\":\"";
  h += FW_VERSION;
  h += "\",\"id\":\"";   h += jsonEsc(robotId);
  h += "\",\"hw\":\"";   h += hwId;
  h += "\",\"name\":\""; h += jsonEsc(robotNick);
  h += "\",\"lock\":";   h += (CONTROL_PASSWORD[0] ? "true" : "false");
  h += ",\"pwtag\":\"";  h += pwTag;
  h += "\",\"caps\":";   h += capsJson();
  h += "}";
  return h;
}

void cloudWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      cloudLinked = true;
      Serial.println("[cloud] serverə qoşuldu");
      cloudTxPush(helloJson());
      break;
    }
    case WStype_DISCONNECTED:
      if (cloudLinked) Serial.println("[cloud] bağlantı kəsildi");
      cloudLinked = false;
      break;
    case WStype_TEXT: {
      if (length == 0 || length > 256) break;           // əmrlər qısadır
      String* p = new String();
      p->concat((const char*)payload, length);
      if (!cloudRxQ || xQueueSend(cloudRxQ, &p, 0) != pdTRUE) delete p;
      break;
    }
    default: break;
  }
}

void cloudTimeSync() {                                  // TLS sertifikat tarixi üçün lazımdır
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  for (int i = 0; i < 40 && time(nullptr) < (time_t)1700000000; i++) vTaskDelay(pdMS_TO_TICKS(250));
}

void cloudBegin() {
  cloudWs.onEvent(cloudWsEvent);
  const uint8_t* bundle = NULL;
  size_t blen = 0;
  cloudTlsVerified = false;
  bool done = false;
  cloudPath = String(CLOUD_PATH) + "?id=" + robotId + "&hw=" + hwId;   // ID + MAC yolda (hello-dan əvvəl düzgün qeydiyyat)
#if defined(ESP_ARDUINO_VERSION) && defined(ESP_ARDUINO_VERSION_VAL)
#if ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 4)
  if (cloudVerify && caBundleAvailable(&bundle, &blen)) {
    cloudWs.beginSslWithBundle(cloudHost.c_str(), CLOUD_PORT, cloudPath.c_str(), bundle, blen, "");
    cloudTlsVerified = true;
    done = true;
  }
#endif
#endif
  if (!done) {
    cloudWs.beginSSL(cloudHost.c_str(), CLOUD_PORT, cloudPath.c_str(), "", "");   // şifrəli, sertifikat yoxlanmır
  }
  (void)bundle; (void)blen;
  String auth = String("Bearer ") + cloudKey;
  cloudWs.setAuthorization(auth.c_str());
  cloudWs.setReconnectInterval(3000);
  cloudWs.enableHeartbeat(15000, 4000, 2);                // ölü bağlantını 20-30 san-də aşkar edir
  Serial.print("[cloud] hədəf: "); Serial.print(cloudHost); Serial.print(cloudPath);
  Serial.println(cloudTlsVerified ? "  (TLS sertifikatı yoxlanır)" : "  (TLS şifrəli, sertifikat YOXLANMIR)");
}

// Cloud task-ın bir addımı (ayrıca funksiya: host-da test etmək üçün)
static bool g_staStarted = false, g_wsStarted = false;
void cloudStep() {
  if (!g_staStarted) {
    WiFi.begin(staSsid.c_str(), staPass.length() ? staPass.c_str() : NULL);
    Serial.print("[wifi] qoşulur: "); Serial.println(staSsid);
    g_staStarted = true;
  }
  if (WiFi.status() != WL_CONNECTED) {
    cloudLinked = false;
    vTaskDelay(pdMS_TO_TICKS(250));
    return;
  }
  if (!cloudOn || cloudHost.length() == 0 || cloudKey.length() == 0) {
    vTaskDelay(pdMS_TO_TICKS(500));
    return;
  }
  if (!g_wsStarted) {
    cloudTimeSync();
    cloudBegin();
    g_wsStarted = true;
  }
  cloudWs.loop();                                         // TLS qoşulması burada bloklaya bilər — problem deyil, ayrıca core
  String* p;
  while (xQueueReceive(cloudTxQ, &p, 0) == pdTRUE) {
    if (cloudWs.isConnected()) cloudWs.sendTXT(*p);
    delete p;
  }
}

void cloudTask(void*) {
  for (;;) {
    cloudStep();
    vTaskDelay(pdMS_TO_TICKS(2));
  }
}

void cloudStart() {
  cloudRxQ = xQueueCreate(16, sizeof(String*));
  cloudTxQ = xQueueCreate(8,  sizeof(String*));
  xTaskCreatePinnedToCore(cloudTask, "cloud", 16384, NULL, 1, NULL, 0);
}

// loop() tərəfi: gələn əmri icra et, cavabı növbəyə qoy
void cloudHandle(const String& m) {
  if (m.length() < 5 || m.charAt(0) != 'R' || m.charAt(1) != '|') return;
  int p2 = m.indexOf('|', 2);
  if (p2 < 0) return;
  long gid = m.substring(2, p2).toInt();
  String uri = m.substring(p2 + 1);
  String path = uri, qs;
  int qi = uri.indexOf('?');
  if (qi >= 0) { path = uri.substring(0, qi); qs = uri.substring(qi + 1); }

  const HttpRoute* r = findRoute(path);
  rq.useCloud(qs);
  if (!r)               rq.send(404, "text/plain", "UNKNOWN");
  else if (!r->cloudOk) rq.send(403, "text/plain", "FORBIDDEN");
  else                  r->fn();

  String out;
  out.reserve(rq.body.length() + 48);
  out  = "{\"t\":\"res\",\"id\":";
  out += String(gid);
  out += ",\"c\":";
  out += String(rq.code);
  out += ",\"d\":";
  if (rq.ctype == "application/json") out += rq.body;
  else { out += '"'; out += jsonEsc(rq.body); out += '"'; }
  out += "}";
  rq.useHttp();
  cloudTxPush(out);
}

void cloudPoll() {
  if (cloudRxQ) {
    String* p;
    for (int n = 0; n < 4 && xQueueReceive(cloudRxQ, &p, 0) == pdTRUE; n++) {
      cloudHandle(*p);
      delete p;
    }
  }
  // Təhlükəsizlik: cloud-dan sürərkən əlaqə kəsilsə və ya əmr gəlmirsə dayan
  // Təhlükəsizlik: lazer cloud-dan yandırılıbsa və bağlantı kəsilibsə — söndür
  if (laserFromCloud && !cloudLinked) { laserSet(false); laserFromCloud = false; }
  if (cloudDriving) {
    if (robotMode != MODE_MANUAL || tankDir == "STOP") {
      cloudDriving = false;
    } else if (!cloudLinked || millis() - cloudDriveAt > CLOUD_DEADMAN_MS) {
      tank_stop();
      cloudDriving = false;
    }
  }
}

// ================= SETUP =================
void setup() {
  Serial.begin(115200);

  // ── Robotun kimliyi və modulları ──
  identityInit();
  pwTag = makePwTag();
  if (!robotIdValid()) Serial.println("!!! ROBOT_ID yanlışdır: yalnız hərf, rəqəm, - və _ (1-32 simvol). Saytda smars-1 kimi görünəcək.");
  if (CONTROL_PASSWORD[0] == 0) Serial.println("!!! CONTROL_PASSWORD boşdur — saytı açan hər kəs bu robotu idarə edə bilər!");
  Serial.printf("Robot ID: %s  ad: %s  MAC: %s\n", robotId.c_str(), robotNick.c_str(), hwId.c_str());
  Serial.printf("Modullar — IR:%s  HC-SR04:%s  Kürək:%s  Servo:%s  Lazer:%s\n",
                HAS_IR ? "var" : "yox", HAS_ULTRASONIC ? "var" : "yox", HAS_SHOVEL ? "var" : "yox", HAS_SERVO_ARM ? "var" : "yox",
                HAS_LASER ? "var" : "yox");

  // ── Flash yaddaşdan ayarları yüklə ──
  prefs.begin("tank", false);
  espHealthInit();                     // son reset səbəbi (brownout?) + temperatur/gərginlik
  espHealthUpdate();
  Serial.printf("Son başlama: %s  (brownout sayı: %lu)\n", espRstWhy, (unsigned long)espBodCount);
  settingsLoad();
  apSsid = prefs.getString("apSsid", DEFAULT_AP_SSID);
  apPass = prefs.getString("apPass", DEFAULT_AP_PASS);
  if (apSsid.length() < 1) apSsid = DEFAULT_AP_SSID;

  // Cloud ayarları
  staSsid     = prefs.getString("staSsid", DEFAULT_STA_SSID);
  staPass     = prefs.getString("staPass", DEFAULT_STA_PASS);
  cloudHost   = cleanHost(prefs.getString("cHost", DEFAULT_CLOUD_HOST));
  cloudKey    = prefs.getString("cKey", DEFAULT_CLOUD_KEY);
  cloudOn     = prefs.getBool("cOn", DEFAULT_CLOUD_HOST[0] != 0);
  cloudVerify = prefs.getBool("cVerify", true);

  pinMode(PIN_FACTORY_BTN, INPUT_PULLUP);

  // HC-SR04
  if (HAS_ULTRASONIC) {
    pinMode(TRIG_PIN, OUTPUT);
    pinMode(ECHO_PIN, INPUT);
  }

  // Shift register pinləri
  pinMode(PIN_MOTOR_LATCH, OUTPUT);
  pinMode(PIN_MOTOR_CLK,   OUTPUT);
  pinMode(PIN_MOTOR_DATA,  OUTPUT);
  pinMode(PIN_MOTOR_EN,    OUTPUT);
  digitalWrite(PIN_MOTOR_EN, LOW);
  latch_tx();

  // LEDC (DC motorlar)
  ledcAttach(PIN_M1_PWM, cfg.pwmFreq, MOTOR_PWM_RES);
  ledcAttach(PIN_M2_PWM, cfg.pwmFreq, MOTOR_PWM_RES);
  ledcWrite(PIN_M1_PWM, 0);
  ledcWrite(PIN_M2_PWM, 0);

  // IR sensorlar (ADC1, 12-bit)
  analogReadResolution(12);
  if (HAS_IR) {
    for (int i = 0; i < IR_COUNT; i++) pinMode(IR_PINS[i], INPUT);
  }
  applyIrInterval();

  // Məsafə süzgəci
  distReset();

  // ── Lazer (həmişə sönük başlayır) ──
  if (HAS_LASER) { pinMode(LASER_PIN, OUTPUT); laserSet(false); }

  // ── Servo qoşulması ──
  gripperAngle = clampAngle(cfg.grpStart, cfg.grpLo, cfg.grpHi);
  elbowAngle   = clampAngle(cfg.elbStart, cfg.elbLo, cfg.elbHi);
  if (HAS_SERVO_ARM) {
    ESP32PWM::allocateTimer(0);
    ESP32PWM::allocateTimer(1);
    gripperServo.setPeriodHertz(50);
    elbowServo.setPeriodHertz(50);
    gripperServo.attach(GRIPPER_SERVO, cfg.srvMin, cfg.srvMax);
    elbowServo.attach(ELBOW_SERVO,    cfg.srvMin, cfg.srvMax);
    gripperServo.write(gripperAngle);
    elbowServo.write(elbowAngle);
  }

  // ================= WIFI SOFTAP =================
  bool useSta = staSsid.length() > 0;
  WiFi.persistent(false);                          // Wi-Fi ayarlarını ESP-nin öz yaddaşına yazma (bizim NVS var)
  WiFi.mode(useSta ? WIFI_AP_STA : WIFI_AP);
  WiFi.setSleep(false);                            // gecikməni azaldır
  WiFi.softAPConfig(AP_LOCAL_IP, AP_GATEWAY, AP_SUBNET);
  bool apOk = WiFi.softAP(apSsid.c_str(), apPass.length() ? apPass.c_str() : NULL);

  Serial.println();
  if (apOk) {
    Serial.println("SoftAP açıldı!");
    Serial.print("SSID: ");  Serial.println(apSsid);
    Serial.print("Şifrə: "); Serial.println(apPass);
    Serial.print("IP: ");    Serial.println(WiFi.softAPIP());
  } else {
    Serial.println("SoftAP açılmadı! Yenidən cəhd edin.");
  }

  // HTTP route-lar
  server.on("/", HTTP_GET, []() { rq.useHttp(); handleRoot(); });
  for (int i = 0; i < N_ROUTES; i++) {
    server.on(ROUTES[i].path, HTTP_GET, [i]() { rq.useHttp(); ROUTES[i].fn(); });
  }
  server.begin();
  Serial.println("Server hazır.");

  // Ev Wi-Fi-a qoşulma + cloud WebSocket (ayrıca task-da — setup/loop bloklanmır)
  if (useSta) {
    WiFi.setAutoReconnect(true);
    cloudStart();
  }
}

// ================= LOOP =================
void loop() {
  server.handleClient();
  cloudPoll();                         // cloud əmrləri + sürüş təhlükəsizliyi
  irUpdate();

  switch (robotMode) {
    case MODE_AVOID: avoidLoop();      break;
    case MODE_LINE:  lineFollowLoop(); break;
    case MODE_ARENA: arenaLoop();      break;
    default: break;                    // MODE_MANUAL – əmrlər web-dən gəlir
  }

  settingsFlush(false);                // dəyişən ayarları flash-a yaz
  factoryButtonCheck();                // BOOT düyməsi 5 san → zavod ayarları
  espHealthUpdate();                   // ESP32 temperaturu / gərginliyi (2 san-dən bir)
}
