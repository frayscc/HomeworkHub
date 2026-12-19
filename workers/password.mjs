import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { passwordCodec } from '../lib/password.mjs';

// Hosted Workers limit native PBKDF2 to 100,000 iterations. Keep the same
// 120,000-round format for accounts, PINs and snapshots on both runtimes.
export const workerPasswords = passwordCodec((password, salt) =>
  pbkdf2(sha256, password, salt, { c: 120000, dkLen: 32 }));
