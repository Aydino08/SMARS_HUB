#pragma once
#include "../Arduino.h"
typedef int BaseType_t;
typedef void* QueueHandle_t;
#define pdTRUE 1
#define pdMS_TO_TICKS(ms) (ms)
struct HostQ { std::deque<std::string> items; size_t isz; };   // elementlər bayt kopyası kimi saxlanır
inline QueueHandle_t xQueueCreate(int, size_t sz) { auto* q = new HostQ(); q->isz = sz; return q; }
inline BaseType_t xQueueSend(QueueHandle_t q, const void* item, int) {
  auto* h = (HostQ*)q;
  h->items.emplace_back((const char*)item, h->isz);
  return pdTRUE;
}
inline BaseType_t xQueueReceive(QueueHandle_t q, void* out, int) {
  auto* h = (HostQ*)q;
  if (h->items.empty()) return 0;
  std::memcpy(out, h->items.front().data(), h->isz);
  h->items.pop_front();
  return pdTRUE;
}
inline void vTaskDelay(int) {}
inline BaseType_t xTaskCreatePinnedToCore(void (*)(void*), const char*, int, void*, int, void*, int) { return pdTRUE; }
