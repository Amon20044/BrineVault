// No codec or hash implementation lives here. Use the platform's actual ABI.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE 1
#endif
#define _POSIX_C_SOURCE 200809L
#include <fcntl.h>
#include <stdlib.h>
#include <stdint.h>
#include <zlib.h>
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
typedef CC_SHA256_CTX Context;
void bv_free(Context *p) { free(p); }
Context *bv_new(void) {
    Context *p = malloc(sizeof(*p));
    if (p && CC_SHA256_Init(p) == 1) return p;
    free(p);
    return NULL;
}
int bv_update(Context *p, const unsigned char *in, size_t n) {
    return n <= UINT32_MAX && CC_SHA256_Update(p, in, (CC_LONG)n) == 1;
}
int bv_final(Context *p, unsigned char *out) { return CC_SHA256_Final(out, p) == 1; }
#else
#include <openssl/evp.h>
typedef EVP_MD_CTX Context;
void bv_free(Context *p) { EVP_MD_CTX_free(p); }
Context *bv_new(void) {
    Context *p = EVP_MD_CTX_new();
    if (p && EVP_DigestInit_ex(p, EVP_sha256(), NULL) == 1) return p;
    EVP_MD_CTX_free(p);
    return NULL;
}
int bv_update(Context *p, const unsigned char *in, size_t n) {
    return EVP_DigestUpdate(p, in, n) == 1;
}
int bv_final(Context *p, unsigned char *out) {
    unsigned int written = 0;
    return EVP_DigestFinal_ex(p, out, &written) == 1 && written == 32;
}
#endif

// Consume exactly one gzip member, including its CRC and length trailer.
// Rust allocates a single extra byte so an expansion beyond the declaration fails.
int bv_gunzip(const unsigned char *in, unsigned int n,
              unsigned char *out, unsigned int capacity) {
    z_stream z = {0};
    z.next_in = (Bytef *)in;
    z.avail_in = n;
    z.next_out = out;
    z.avail_out = capacity;
    if (inflateInit2(&z, 15 + 16) != Z_OK) return 0;
    int ok = inflate(&z, Z_FINISH) == Z_STREAM_END &&
             z.avail_in == 0 && z.avail_out == 1;
    return inflateEnd(&z) == Z_OK && ok;
}

int bv_open(int directory, const char *name, int is_dir) {
    return openat(directory == -1 ? AT_FDCWD : directory, name,
                  O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (is_dir ? O_DIRECTORY : 0));
}

// Encode one independent member. Output is bounded before deflation, including
// the worst case of incompressible input and the gzip header and trailer.
unsigned int bv_gzip(const unsigned char *in, unsigned int n,
                     unsigned char *out, unsigned int capacity) {
    z_stream z = {0};
    if (deflateInit2(&z, 6, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) return 0;
    unsigned int written = 0;
    if (deflateBound(&z, n) <= capacity) {
        z.next_in = (Bytef *)in;
        z.avail_in = n;
        z.next_out = out;
        z.avail_out = capacity;
        if (deflate(&z, Z_FINISH) == Z_STREAM_END && z.avail_in == 0)
            written = capacity - z.avail_out;
    }
    return deflateEnd(&z) == Z_OK ? written : 0;
}
