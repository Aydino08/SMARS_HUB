#pragma once
#include <CommonCrypto/CommonDigest.h>   // host (macOS): həqiqi SHA-256
inline int mbedtls_sha256(const unsigned char* in, size_t n, unsigned char* out, int) {
  CC_SHA256(in, (CC_LONG)n, out);
  return 0;
}
