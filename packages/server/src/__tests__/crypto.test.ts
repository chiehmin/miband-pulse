import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  buildEncryptedRequest,
  bytesToUtf8,
  computeClientSign,
  decryptMiResponseText,
  extractRawNonce,
  md5HexUpper,
  rc4Transform,
  SkippedRC4,
  utf8ToBytes,
} from '@miband-pulse/core';
import { decryptString, encryptString } from '../storage/secret.js';

describe('MiCloud crypto & SkippedRC4', () => {
  it('round-trips plaintext through SkippedRC4 (1024-byte keystream skip)', () => {
    const key = utf8ToBytes('0123456789abcdef');
    const plaintext = utf8ToBytes('{"key":"sleep","start_time":1700000000}');
    const cipher = new SkippedRC4(key).process(plaintext);
    expect(Buffer.from(cipher).equals(Buffer.from(plaintext))).toBe(false);
    const decrypted = new SkippedRC4(key).process(cipher);
    expect(bytesToUtf8(decrypted)).toBe(bytesToUtf8(plaintext));
  });

  it('builds encrypted Mi request and decrypts server response', () => {
    const ssecurity = Buffer.from('test-ssecurity-key-1234', 'utf8').toString('base64');
    const fixedNonce = Buffer.from('1234567890ab', 'utf8').toString('base64');
    const payload = JSON.stringify({ key: 'heart_rate', start_time: 100, end_time: 200 });

    const req = buildEncryptedRequest(
      '/app/v1/data/get_fitness_data_by_time',
      ssecurity,
      payload,
      fixedNonce,
    );
    expect(req.nonce).toBe(fixedNonce);
    expect(req.data.length).toBeGreaterThan(0);
    expect(req.rc4Hash.length).toBeGreaterThan(0);
    expect(req.signature.length).toBeGreaterThan(0);

    // Decrypt data back using signedNonce
    const decryptedReq = bytesToUtf8(rc4Transform(req.signedNonce, base64ToBytes(req.data)));
    expect(decryptedReq).toBe(payload);

    // Simulate encrypted server response
    const serverPlain = '{"code":0,"result":{"data_list":[]}}';
    const serverEnc = Buffer.from(
      rc4Transform(req.signedNonce, utf8ToBytes(serverPlain)),
    ).toString('base64');
    expect(decryptMiResponseText(req.signedNonce, serverEnc)).toBe(serverPlain);
  });

  it('computes uppercase MD5 password hash, STS clientSign, and preserves 64-bit nonce precision', () => {
    expect(md5HexUpper('hello')).toBe('5D41402ABC4B2A76B9719D911017C592');
    const sign = computeClientSign('123456789', 'ssecBase64==');
    expect(sign).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(extractRawNonce('{"nonce":1077953830783154176,"code":0}')).toBe('1077953830783154176');
  });

  it('encrypts and decrypts secrets with AES-256-GCM', () => {
    const key = crypto.randomBytes(32);
    const raw = JSON.stringify({ serviceToken: 'tok_abc', ssecurity: 'sec_xyz' });
    const enc = encryptString(raw, key);
    expect(enc.startsWith('v1:')).toBe(true);
    expect(decryptString(enc, key)).toBe(raw);
    expect(() => decryptString(enc, crypto.randomBytes(32))).toThrow();
  });
});
