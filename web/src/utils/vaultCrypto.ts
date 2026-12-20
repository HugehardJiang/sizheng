import type { VaultEnvelope, VaultPayload } from '../types/vault';

export class VaultAuthError extends Error {
  constructor(message = '解锁码不正确') {
    super(message);
    this.name = 'VaultAuthError';
  }
}

export interface DecryptOptions {
  /** Force pure-TypeScript crypto fallback (for testing & non-secure contexts). */
  forcePureJs?: boolean;
}

// ---------------------------------------------------------------------------
// Base64 & Constant-Time Helpers
// ---------------------------------------------------------------------------

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function hasWebCryptoSubtle(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.subtle !== 'undefined'
  );
}

// ---------------------------------------------------------------------------
// Pure-TypeScript SHA-256, HMAC-SHA256, PBKDF2-HMAC-SHA256, AES-256-CTR
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256(message: Uint8Array): Uint8Array {
  const len = message.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(message, 0);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = H[0],
      b = H[1],
      c = H[2],
      d = H[3],
      e = H[4],
      f = H[5],
      g = H[6],
      h = H[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) {
    outView.setUint32(i * 4, H[i], false);
  }
  return out;
}

function hmacSha256Pure(key: Uint8Array, data: Uint8Array): Uint8Array {
  const k = key.length > 64 ? sha256(key) : key;
  const iPad = new Uint8Array(64);
  const oPad = new Uint8Array(64);
  iPad.fill(0x36);
  oPad.fill(0x5c);
  for (let i = 0; i < k.length; i++) {
    iPad[i] ^= k[i];
    oPad[i] ^= k[i];
  }
  const inner = sha256(concatBytes(iPad, data));
  return sha256(concatBytes(oPad, inner));
}

function pbkdf2Sha256Pure(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLen: number,
): Uint8Array {
  const blocks = Math.ceil(dkLen / 32);
  const out = new Uint8Array(blocks * 32);
  const saltBlock = new Uint8Array(salt.length + 4);
  saltBlock.set(salt, 0);

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
    saltBlock[salt.length] = (blockIdx >>> 24) & 0xff;
    saltBlock[salt.length + 1] = (blockIdx >>> 16) & 0xff;
    saltBlock[salt.length + 2] = (blockIdx >>> 8) & 0xff;
    saltBlock[salt.length + 3] = blockIdx & 0xff;

    let u = hmacSha256Pure(password, saltBlock);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter++) {
      u = hmacSha256Pure(password, u);
      for (let j = 0; j < 32; j++) {
        t[j] ^= u[j];
      }
    }
    out.set(t, (blockIdx - 1) * 32);
  }
  return out.subarray(0, dkLen);
}

// FIPS-197 AES-256 S-Box and Rcon
const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36] as const;

function xtime(a: number): number {
  return a & 0x80 ? ((a << 1) ^ 0x1b) & 0xff : (a << 1) & 0xff;
}

function aes256KeySchedule(key: Uint8Array): Uint8Array {
  const rk = new Uint8Array(15 * 16);
  rk.set(key, 0);
  const temp = new Uint8Array(4);
  for (let i = 8; i < 60; i++) {
    const prevOff = (i - 1) * 4;
    temp[0] = rk[prevOff];
    temp[1] = rk[prevOff + 1];
    temp[2] = rk[prevOff + 2];
    temp[3] = rk[prevOff + 3];
    if (i % 8 === 0) {
      const t0 = temp[0];
      temp[0] = AES_SBOX[temp[1]] ^ AES_RCON[i / 8 - 1];
      temp[1] = AES_SBOX[temp[2]];
      temp[2] = AES_SBOX[temp[3]];
      temp[3] = AES_SBOX[t0];
    } else if (i % 8 === 4) {
      temp[0] = AES_SBOX[temp[0]];
      temp[1] = AES_SBOX[temp[1]];
      temp[2] = AES_SBOX[temp[2]];
      temp[3] = AES_SBOX[temp[3]];
    }
    const baseOff = (i - 8) * 4;
    const outOff = i * 4;
    rk[outOff] = rk[baseOff] ^ temp[0];
    rk[outOff + 1] = rk[baseOff + 1] ^ temp[1];
    rk[outOff + 2] = rk[baseOff + 2] ^ temp[2];
    rk[outOff + 3] = rk[baseOff + 3] ^ temp[3];
  }
  return rk;
}

function aes256EncryptBlock(rk: Uint8Array, block: Uint8Array, out: Uint8Array): void {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = block[i] ^ rk[i];

  for (let rnd = 1; rnd <= 14; rnd++) {
    for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];

    const t1 = s[1],
      t5 = s[5],
      t9 = s[9],
      t13 = s[13];
    s[1] = t5;
    s[5] = t9;
    s[9] = t13;
    s[13] = t1;

    const t2 = s[2],
      t6 = s[6];
    s[2] = s[10];
    s[6] = s[14];
    s[10] = t2;
    s[14] = t6;

    const t3 = s[3],
      t7 = s[7],
      t11 = s[11],
      t15 = s[15];
    s[3] = t15;
    s[7] = t3;
    s[11] = t7;
    s[15] = t11;

    if (rnd < 14) {
      for (let c = 0; c < 4; c++) {
        const i = c * 4;
        const a0 = s[i],
          a1 = s[i + 1],
          a2 = s[i + 2],
          a3 = s[i + 3];
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[i] ^= t ^ xtime(a0 ^ a1);
        s[i + 1] ^= t ^ xtime(a1 ^ a2);
        s[i + 2] ^= t ^ xtime(a2 ^ a3);
        s[i + 3] ^= t ^ xtime(a3 ^ a0);
      }
    }

    const rkOff = rnd * 16;
    for (let i = 0; i < 16; i++) s[i] ^= rk[rkOff + i];
  }
  out.set(s, 0);
}

function aes256CtrCryptPure(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const rk = aes256KeySchedule(key);
  const counter = new Uint8Array(iv);
  const ks = new Uint8Array(16);
  const out = new Uint8Array(data.length);

  for (let offset = 0; offset < data.length; offset += 16) {
    aes256EncryptBlock(rk, counter, ks);
    const end = Math.min(16, data.length - offset);
    for (let j = 0; j < end; j++) {
      out[offset + j] = data[offset + j] ^ ks[j];
    }
    for (let idx = 15; idx >= 8; idx--) {
      counter[idx] = (counter[idx] + 1) & 0xff;
      if (counter[idx] !== 0) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gzip Streams
// ---------------------------------------------------------------------------

async function runTransformStream(
  stream: TransformStream<BufferSource, Uint8Array>,
  input: Uint8Array,
): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const readAll = async (): Promise<Uint8Array> => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const bytes = new Uint8Array(value);
        chunks.push(bytes);
        total += bytes.byteLength;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  };

  const [, output] = await Promise.all([writer.write(copy).then(() => writer.close()), readAll()]);
  return output;
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    return runTransformStream(
      new DecompressionStream('gzip') as unknown as TransformStream<BufferSource, Uint8Array>,
      compressed,
    );
  }
  throw new Error('当前浏览器不支持 Gzip 解压');
}

async function gzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    return runTransformStream(
      new CompressionStream('gzip') as unknown as TransformStream<BufferSource, Uint8Array>,
      raw,
    );
  }
  throw new Error('当前运行环境不支持 Gzip 压缩');
}

// ---------------------------------------------------------------------------
// Public Vault Crypto API
// ---------------------------------------------------------------------------

export async function deriveVaultKey(
  passcode: string,
  saltB64: string,
  iterations: number,
  options?: DecryptOptions,
): Promise<Uint8Array> {
  const passBytes = new TextEncoder().encode(passcode);
  const saltBytes = base64ToBytes(saltB64);

  if (!options?.forcePureJs && hasWebCryptoSubtle()) {
    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(passBytes),
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const bits = await globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: toArrayBuffer(saltBytes),
        iterations,
      },
      baseKey,
      64 * 8,
    );
    return new Uint8Array(bits);
  }

  return pbkdf2Sha256Pure(passBytes, saltBytes, iterations, 64);
}

async function verifyMac(
  macKeyBytes: Uint8Array,
  ivAndCt: Uint8Array,
  expectedMac: Uint8Array,
  options?: DecryptOptions,
): Promise<boolean> {
  if (!options?.forcePureJs && hasWebCryptoSubtle()) {
    const hmacKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(macKeyBytes),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await globalThis.crypto.subtle.sign('HMAC', hmacKey, toArrayBuffer(ivAndCt));
    return constantTimeEqual(new Uint8Array(sig), expectedMac);
  }
  const sig = hmacSha256Pure(macKeyBytes, ivAndCt);
  return constantTimeEqual(sig, expectedMac);
}

async function aesCtrCrypt(
  encKeyBytes: Uint8Array,
  ivBytes: Uint8Array,
  data: Uint8Array,
  options?: DecryptOptions,
): Promise<Uint8Array> {
  if (!options?.forcePureJs && hasWebCryptoSubtle()) {
    const aesKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(encKeyBytes),
      { name: 'AES-CTR' },
      false,
      ['decrypt'],
    );
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-CTR',
        counter: toArrayBuffer(ivBytes),
        length: 64,
      },
      aesKey,
      toArrayBuffer(data),
    );
    return new Uint8Array(plainBuf);
  }
  return aes256CtrCryptPure(encKeyBytes, ivBytes, data);
}

export async function decryptVaultWithRawKeyBytes(
  envelope: VaultEnvelope,
  rawKey: Uint8Array,
  options?: DecryptOptions,
): Promise<VaultPayload> {
  if (envelope.v !== 1 || envelope.enc !== 'gzip' || rawKey.length !== 64) {
    throw new VaultAuthError('资料包格式无效或凭据已失效');
  }
  const encKey = rawKey.subarray(0, 32);
  const macKey = rawKey.subarray(32, 64);
  const iv = base64ToBytes(envelope.iv);
  const mac = base64ToBytes(envelope.mac);
  const ct = base64ToBytes(envelope.ct);

  const valid = await verifyMac(macKey, concatBytes(iv, ct), mac, options);
  if (!valid) {
    throw new VaultAuthError('解锁码不正确');
  }

  const compressed = await aesCtrCrypt(encKey, iv, ct, options);
  const jsonBytes = await gunzipBytes(compressed);
  const text = new TextDecoder().decode(jsonBytes);
  const parsed = JSON.parse(text) as Partial<VaultPayload>;
  return {
    version: 1,
    courseId: parsed.courseId,
    generatedAt: parsed.generatedAt ?? '',
    guide: {
      title: parsed.guide?.title ?? '冲刺资料',
      subtitle: parsed.guide?.subtitle,
      blocks: Array.isArray(parsed.guide?.blocks) ? parsed.guide.blocks : [],
    },
    comprehensive: Array.isArray(parsed.comprehensive) ? parsed.comprehensive : [],
    predicted: Array.isArray(parsed.predicted) ? parsed.predicted : [],
    sprint: Array.isArray(parsed.sprint) ? parsed.sprint : [],
    predictedQuestions: Array.isArray(parsed.predictedQuestions) ? parsed.predictedQuestions : [],
    sprintQuestions: Array.isArray(parsed.sprintQuestions) ? parsed.sprintQuestions : [],
  };
}

export async function decryptVaultWithPasscode(
  envelope: VaultEnvelope,
  passcode: string,
  options?: DecryptOptions,
): Promise<{ payload: VaultPayload; rawKeyB64: string }> {
  const trimmed = passcode.trim();
  if (!trimmed) {
    throw new VaultAuthError('请输入解锁码');
  }
  const rawKey = await deriveVaultKey(
    trimmed,
    envelope.salt ?? '',
    envelope.iter ?? 100000,
    options,
  );
  const payload = await decryptVaultWithRawKeyBytes(envelope, rawKey, options);
  return { payload, rawKeyB64: bytesToBase64(rawKey) };
}

export async function decryptVaultWithRawKey(
  envelope: VaultEnvelope,
  rawKeyB64: string,
  options?: DecryptOptions,
): Promise<VaultPayload> {
  const rawKey = base64ToBytes(rawKeyB64);
  return decryptVaultWithRawKeyBytes(envelope, rawKey, options);
}

/** Deterministic helper used by unit tests (always uses pure-JS or Web Crypto). */
export async function encryptVaultForTest(
  payload: VaultPayload,
  passcode: string,
  iterations = 1000,
): Promise<VaultEnvelope> {
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(16);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(salt);
    globalThis.crypto.getRandomValues(iv);
  } else {
    salt.fill(0x11);
    iv.fill(0x22);
  }
  const saltB64 = bytesToBase64(salt);
  const rawKey = await deriveVaultKey(passcode, saltB64, iterations, { forcePureJs: true });
  const encKey = rawKey.subarray(0, 32);
  const macKey = rawKey.subarray(32, 64);

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await gzipBytes(jsonBytes);
  const ct = aes256CtrCryptPure(encKey, iv, compressed);
  const mac = hmacSha256Pure(macKey, concatBytes(iv, ct));

  return {
    v: 1,
    alg: 'PBKDF2-SHA256/AES-256-CTR+HMAC-SHA256',
    enc: 'gzip',
    iter: iterations,
    salt: saltB64,
    iv: bytesToBase64(iv),
    mac: bytesToBase64(mac),
    ct: bytesToBase64(ct),
  };
}
