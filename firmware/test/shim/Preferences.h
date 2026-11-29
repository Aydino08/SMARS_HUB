#pragma once
#include "Arduino.h"
struct Preferences {
  bool begin(const char*, bool) { return true; }
  int getInt(const char*, int d) { return d; }
  float getFloat(const char*, float d) { return d; }
  bool getBool(const char*, bool d) { return d; }
  String getString(const char*, String d) { return d; }
  void putInt(const char*, int) {}
  void putFloat(const char*, float) {}
  void putBool(const char*, bool) {}
  void putString(const char*, const String&) {}
  void clear() {}
};
