#pragma once
#include "Arduino.h"
#define WL_CONNECTED 3
#define WIFI_AP 2
#define WIFI_AP_STA 3
struct WiFiT {
  int st = WL_CONNECTED;
  int status() { return st; }
  IPAddress localIP() { return IPAddress(192, 168, 1, 50); }
  IPAddress softAPIP() { return IPAddress(192, 168, 4, 1); }
  int RSSI() { return -55; }
  void persistent(bool) {}
  void mode(int) {}
  void setSleep(bool) {}
  bool softAPConfig(IPAddress, IPAddress, IPAddress) { return true; }
  bool softAP(const char*, const char*) { return true; }
  void begin(const char*, const char*) {}
  void setAutoReconnect(bool) {}
};
inline WiFiT WiFi;
