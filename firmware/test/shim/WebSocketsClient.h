#pragma once
#include "Arduino.h"
enum WStype_t { WStype_ERROR, WStype_DISCONNECTED, WStype_CONNECTED, WStype_TEXT, WStype_BIN };
struct WebSocketsClient {
  typedef void (*Ev)(WStype_t, uint8_t*, size_t);
  Ev ev = nullptr;
  std::string url, auth;
  void onEvent(Ev e) { ev = e; }
  void beginSslWithBundle(const char*, uint16_t, const char* u, const uint8_t*, size_t, const char*) { url = u; }
  void beginSSL(const char*, uint16_t, const char* u, const char*, const char*) { url = u; }
  void setAuthorization(const char* a) { auth = a; }
  void setReconnectInterval(unsigned long) {}
  void enableHeartbeat(uint32_t, uint32_t, uint8_t) {}
  void loop() {}
  bool isConnected() { return true; }
  bool sendTXT(String&) { return true; }
};
