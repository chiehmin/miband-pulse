import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractRawNonce } from '../miclient/auth.js';
import {
  buildEncryptedRequest,
  computeClientSign,
  decryptMiResponse,
  md5HexUpper,
  rc4Transform,
  SkippedRC4,
} from '../miclient/crypto.js';
import { decryptString, encryptString } from '../storage/secret.js';

describe('MiCloud crypto & SkippedRC4', () => {
  it('round-trips plaintext through SkippedRC4 (1024-byte keystream skip)', () => {
    const key = Buffer.from('0123456789abcdef', 'utf8');
    const plaintext = Buffer.from('{"key":"sleep","start_time":1700000000}', 'utf8');
    const cipher = new SkippedRC4(key).process(plaintext);
    expect(cipher.equals(plaintext)).toBe(false);
    const decrypted = new SkippedRC4(key).process(cipher);
    expect(decrypted.toString('utf8')).toBe(plaintext.toString('utf8'));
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
    const decryptedReq = rc4Transform(req.signedNonce, Buffer.from(req.data, 'base64')).toString(
      'utf8',
    );
    expect(decryptedReq).toBe(payload);

    // Simulate encrypted server response
    const serverPlain = '{"code":0,"result":{"data_list":[]}}';
    const serverEnc = rc4Transform(req.signedNonce, Buffer.from(serverPlain, 'utf8')).toString(
      'base64',
    );
    expect(decryptMiResponse(req.signedNonce, serverEnc).toString('utf8')).toBe(serverPlain);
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
