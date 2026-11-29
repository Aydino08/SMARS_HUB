#pragma once
#include "Arduino.h"
enum HTTPMethod { HTTP_GET = 1 };
struct WebServer {
  explicit WebServer(int) {}
  std::map<std::string, std::string> args;
  int lastCode = 0;
  std::string lastBody;
  void on(const char*, HTTPMethod, std::function<void()>) {}
  void begin() {}
  void handleClient() {}
  bool hasArg(const char* n) { return args.count(n) > 0; }
  String arg(const char* n) { auto it = args.find(n); return it == args.end() ? String() : String(it->second); }
  void send(int c, const char*, const String& b) { lastCode = c; lastBody = b.s; }
  void send_P(int c, const char*, const char* b) { lastCode = c; lastBody = b; }
};
