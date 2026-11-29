// Firmware-in kompüterdə (host) sınağı: smars_robot.ino stub Arduino/ESP32 başlıqları ilə kompilyasiya olunur,
// sonra serverin göndərdiyi "R|id|/yol?..." əmrləri icra edilir və cavablar (JSON sətirləri) çap olunur.
// İşlətmək: node firmware/test/check-firmware.mjs   (kompilyasiya + yoxlama)
#include "shim/Arduino.h"
#ifndef SKETCH
#define SKETCH "../smars_robot/smars_robot.ino"
#endif
#include SKETCH

static std::string lastTx() {
  std::string out;
  String* p;
  while (xQueueReceive(cloudTxQ, &p, 0) == pdTRUE) { out = p->s; delete p; }
  return out;
}
static void cmd(const char* line) {
  cloudHandle(String(line));
  std::printf("RES %s\n", lastTx().c_str());
}

int main() {
  setup();
  cloudLinked = true;                       // serverə qoşulub kimi
  std::printf("HELLO %s\n", helloJson().c_str());
  cloudBegin();                             // həqiqi qoşulma funksiyası (stub WebSocketsClient yolu yadda saxlayır)
  std::printf("PATH %s\n", cloudWs.url.c_str());
  std::printf("AUTH %s\n", cloudWs.auth.c_str());
  cmd("R|1|/status");
  cmd("R|2|/auth?pw=yanlis");
  cmd("R|3|/auth?pw=1234abcd");
  cmd("R|4|/mode?m=2");
  cmd("R|5|/mode?m=3");
  cmd("R|6|/mode?m=0");
  cmd("R|7|/settings");
  cmd("R|8|/servo?grip=45");
  cmd("R|9|/wifi");
  cmd("R|10|/tank?dir=F");
  cmd("R|11|/mode?m=1");
  cmd("R|12|/tank?dir=F");
  cmd("R|13|/mode?m=9");
  for (int i = 0; i < 10; i++) { cloudHandle(String("R|20|/auth?pw=x") + i); lastTx(); }
  cmd("R|30|/auth?pw=1234abcd");            // blokdadır → 429
  g_millis += AUTH_BLOCK_MS + 10;
  cmd("R|31|/auth?pw=1234abcd");            // blok bitdi → 200
  cmd("R|32|/auth?pw=1234%61bcd");          // URL-kodlu parol da düz oxunur (%61 = a)
  cmd("R|33|/nope");
  // lazer
  cmd("R|40|/laser?on=1");
  cmd("R|41|/status");
  cmd("R|42|/laser?on=0");
  cmd("R|43|/laser?on=1");
  cloudLinked = false;                      // cloud bağlantısı kəsildi → cloud-dan yandırılmış lazer sönməlidir
  cloudPoll();
  std::printf("LASER_AFTER_DISCONNECT %d\n", laserOn ? 1 : 0);
  cloudLinked = true;
  cmd("R|44|/laser");
  return 0;
}
