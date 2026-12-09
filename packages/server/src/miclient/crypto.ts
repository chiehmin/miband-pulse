import crypto from 'node:crypto';

/**
 * Xiaomi variant of RC4 that skips the first 1024 bytes of keystream.
 */
export class SkippedRC4 {
  private readonly s = new Uint8Array(256);
  private i = 0;
  private j = 0;

  constructor(key: Uint8Array) {
    if (key.length === 0) {
      throw new Error('RC4 key must not be empty');
    }
    for (let idx = 0; idx < 256; idx++) {
      this.s[idx] = idx;
    }
    let j = 0;
    for (let idx = 0; idx < 256; idx++) {
      j = (j + this.s[idx] + key[idx % key.length]) & 0xff;
      const tmp = this.s[idx];
      this.s[idx] = this.s[j];
      this.s[j] = tmp;
    }
    // Xiaomi protocol skips the first 1024 keystream bytes.
    this.nextBytes(1024);
  }

  private nextBytes(count: number): void {
    for (let n = 0; n < count; n++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.s[this.i]) & 0xff;
      const tmp = this.s[this.i];
      this.s[this.i] = this.s[this.j];
      this.s[this.j] = tmp;
    }
  }

  process(input: Uint8Array): Buffer {
    const out = Buffer.allocUnsafe(input.length);
    for (let n = 0; n < input.length; n++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.s[this.i]) & 0xff;
      const tmp = this.s[this.i];
      this.s[this.i] = this.s[this.j];
      this.s[this.j] = tmp;
      const k = this.s[(this.s[this.i] + this.s[this.j]) & 0xff];
      out[n] = input[n] ^ k;
    }
    return out;
  }
}

export interface EncryptedMiRequest {
  nonce: string;
  data: string;
  rc4Hash: string;
  signature: string;
  signedNonce: string;
}

export function sha1(input: Buffer | string): Buffer {
  return crypto.createHash('sha1').update(input).digest();
}

export function sha256(input: Buffer | string): Buffer {
  return crypto.createHash('sha256').update(input).digest();
}

export function md5HexUpper(input: string): string {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex').toUpperCase();
}

export function generateNonce(nowSec = Math.floor(Date.now() / 1000)): string {
  const buf = Buffer.alloc(12);
  crypto.randomBytes(8).copy(buf, 0);
  const minutes = Math.floor(nowSec / 60);
  buf.writeUInt32BE(minutes >>> 0, 8);
  return buf.toString('base64');
}

export function computeSignedNonce(ssecurityBase64: string, nonceBase64: string): string {
  const ssec = Buffer.from(ssecurityBase64, 'base64');
  const nonce = Buffer.from(nonceBase64, 'base64');
  return sha256(Buffer.concat([ssec, nonce])).toString('base64');
}

export function rc4Transform(signedNonceBase64: string, payload: Uint8Array): Buffer {
  const key = Buffer.from(signedNonceBase64, 'base64');
  return new SkippedRC4(key).process(payload);
}

export function buildEncryptedRequest(
  path: string,
  ssecurity: string,
  plaintext: string,
  nonceOverride?: string,
): EncryptedMiRequest {
  const nonce = nonceOverride ?? generateNonce();
  const signedNonce = computeSignedNonce(ssecurity, nonce);

  const preHashInput = `POST&${path}&data=${plaintext}&${signedNonce}`;
  const rc4HashPlain = sha1(preHashInput).toString('base64');
  const rc4Hash = rc4Transform(signedNonce, Buffer.from(rc4HashPlain, 'utf8')).toString('base64');

  const data = rc4Transform(signedNonce, Buffer.from(plaintext, 'utf8')).toString('base64');

  const sigInput = `POST&${path}&data=${data}&rc4_hash__=${rc4Hash}&${signedNonce}`;
  const signature = sha1(sigInput).toString('base64');

  return { nonce, data, rc4Hash, signature, signedNonce };
}

export function decryptMiResponse(signedNonce: string, responseBase64: string): Buffer {
  const ciphertext = Buffer.from(responseBase64.trim(), 'base64');
  return rc4Transform(signedNonce, ciphertext);
}

/**
 * Computes Xiaomi Passport STS `clientSign` query parameter:
 * base64(SHA-1("nonce=" + nonce + "&" + ssecurity))
 */
export function computeClientSign(nonce: string | number, ssecurity: string): string {
  return sha1(`nonce=${nonce}&${ssecurity}`).toString('base64');
}

export function generateDeviceId(): string {
  return `wb_${crypto.randomBytes(12).toString('hex')}`;
}
