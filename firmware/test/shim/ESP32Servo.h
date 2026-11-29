#pragma once
#include "Arduino.h"
struct Servo {
  int a = -1;
  void attach(int, int, int) {}
  void detach() {}
  void write(int v) { a = v; }
  void setPeriodHertz(int) {}
};
struct ESP32PWM { static void allocateTimer(int) {} };
