// Minimal host "Arduino + ESP32" stub — YALNIZ firmware-i kompüterdə kompilyasiya / sınaq üçün.
#pragma once
#include <algorithm>
#include <cmath>
#include <math.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <functional>
#include <map>
#include <string>

#define HIGH 1
#define LOW 0
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define MSBFIRST 1
#define PROGMEM
#define constrain(amt, low, high) ((amt) < (low) ? (low) : ((amt) > (high) ? (high) : (amt)))
#define ESP_ARDUINO_VERSION_VAL(a, b, c) (((a) << 16) | ((b) << 8) | (c))
#define ESP_ARDUINO_VERSION ESP_ARDUINO_VERSION_VAL(3, 0, 7)

class String {
 public:
  std::string s;
  String() {}
  String(const char* c) : s(c ? c : "") {}
  String(const std::string& x) : s(x) {}
  explicit String(char c) : s(1, c) {}
  String(int v) : s(std::to_string(v)) {}
  String(unsigned int v) : s(std::to_string(v)) {}
  String(long v) : s(std::to_string(v)) {}
  String(unsigned long v) : s(std::to_string(v)) {}
  String(float v, unsigned int dec = 2) { fmt(v, dec); }
  String(double v, unsigned int dec = 2) { fmt(v, dec); }
  unsigned int length() const { return (unsigned int)s.size(); }
  char charAt(unsigned int i) const { return i < s.size() ? s[i] : 0; }
  char operator[](unsigned int i) const { return charAt(i); }
  const char* c_str() const { return s.c_str(); }
  void reserve(unsigned int n) { s.reserve(n); }
  String substring(unsigned int a) const { return a >= s.size() ? String() : String(s.substr(a)); }
  String substring(unsigned int a, unsigned int b) const {
    if (a > b) std::swap(a, b);
    if (a >= s.size()) return String();
    return String(s.substr(a, std::min<size_t>(b, s.size()) - a));
  }
  int indexOf(char c, unsigned int from = 0) const { auto p = s.find(c, from); return p == std::string::npos ? -1 : (int)p; }
  int indexOf(const String& x, unsigned int from = 0) const { auto p = s.find(x.s, from); return p == std::string::npos ? -1 : (int)p; }
  long toInt() const { return std::strtol(s.c_str(), nullptr, 10); }
  float toFloat() const { return std::strtof(s.c_str(), nullptr); }
  bool startsWith(const String& p) const { return s.compare(0, p.s.size(), p.s) == 0; }
  void remove(unsigned int i, unsigned int n) { if (i < s.size()) s.erase(i, n); }
  void trim() {
    size_t a = s.find_first_not_of(" \t\r\n"), b = s.find_last_not_of(" \t\r\n");
    s = a == std::string::npos ? std::string() : s.substr(a, b - a + 1);
  }
  bool concat(const char* c, unsigned int n) { s.append(c, n); return true; }
  void toUpperCase() { for (auto& ch : s) ch = (char)std::toupper((unsigned char)ch); }
  String& operator+=(const String& x) { s += x.s; return *this; }
  String& operator+=(const char* c) { s += c; return *this; }
  String& operator+=(char c) { s += c; return *this; }
  String& operator+=(int v) { s += std::to_string(v); return *this; }
  String& operator+=(unsigned int v) { s += std::to_string(v); return *this; }
  String& operator+=(long v) { s += std::to_string(v); return *this; }
  String& operator+=(unsigned long v) { s += std::to_string(v); return *this; }
  bool operator==(const String& x) const { return s == x.s; }
  bool operator==(const char* c) const { return s == (c ? c : ""); }
  bool operator!=(const String& x) const { return s != x.s; }
  bool operator!=(const char* c) const { return !(*this == c); }

 private:
  void fmt(double v, unsigned int dec) { char b[64]; std::snprintf(b, sizeof b, "%.*f", (int)dec, v); s = b; }
};
inline String operator+(const String& a, const String& b) { String r(a); r += b; return r; }
inline String operator+(const String& a, const char* b) { String r(a); r += b; return r; }
inline String operator+(const char* a, const String& b) { String r(a); r += b; return r; }
inline String operator+(const String& a, char b) { String r(a); r += b; return r; }
inline String operator+(const String& a, int b) { String r(a); r += b; return r; }
inline String operator+(const String& a, unsigned int b) { String r(a); r += b; return r; }
inline String operator+(const String& a, long b) { String r(a); r += b; return r; }
inline String operator+(const String& a, unsigned long b) { String r(a); r += b; return r; }

struct SerialT {
  void begin(int) {}
  template <class T> void print(const T&) {}
  template <class T> void println(const T&) {}
  void println() {}
  template <class... A> void printf(const char*, A...) {}
};
inline SerialT Serial;
struct EspT {
  uint64_t mac = 0xffeeddccbbaaULL;          // baytlar: aa bb cc dd ee ff (ESP32 kimi kiçik-endian)
  void restart() { std::printf("[ESP.restart]\n"); }
  uint64_t getEfuseMac() { return mac; }
};
inline EspT ESP;

class IPAddress {
 public:
  uint8_t b[4] = {0, 0, 0, 0};
  IPAddress() {}
  IPAddress(int a, int c, int d, int e) { b[0] = a; b[1] = c; b[2] = d; b[3] = e; }
  String toString() const { char t[20]; std::snprintf(t, sizeof t, "%d.%d.%d.%d", b[0], b[1], b[2], b[3]); return String(t); }
};

// GPIO / zaman (host): millis() test tərəfindən idarə olunur
inline unsigned long g_millis = 1000;
inline unsigned long millis() { return g_millis; }
inline void delay(unsigned long ms) { g_millis += ms; }
inline void delayMicroseconds(unsigned) {}
inline void pinMode(int, int) {}
inline void digitalWrite(int, int) {}
inline int digitalRead(int) { return HIGH; }
inline int analogRead(int) { return 1000; }
inline void analogReadResolution(int) {}
inline void shiftOut(int, int, int, uint8_t) {}
inline unsigned long pulseIn(int, int, unsigned long) { return 58 * 40; }
inline long random(long n) { return n > 0 ? std::rand() % n : 0; }
inline bool ledcAttach(int, uint32_t, uint8_t) { return true; }
inline bool ledcWrite(int, uint32_t) { return true; }
inline uint32_t ledcChangeFrequency(int, uint32_t f, uint8_t) { return f; }
inline void configTime(long, int, const char*, const char*) {}
inline float temperatureRead() { return 47.25f; }                 // çipin daxili sensoru (host: sabit)
inline uint32_t analogReadMilliVolts(int) { return 1650; }        // 3.3V / 2 (100k/100k bölücü)
