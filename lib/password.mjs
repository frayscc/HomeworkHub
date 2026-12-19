import crypto from 'node:crypto';

export function passwordCodec(derive) {
  function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = Buffer.from(derive(String(password), salt)).toString('hex');
    return `${salt}:${hash}`;
  }

  function verifyPassword(password, stored) {
    const [salt, hash] = String(stored || '').split(':');
    if (!salt || !/^[0-9a-f]{64}$/.test(hash)) return false;
    const test = hashPassword(password, salt).split(':')[1];
    return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(test));
  }
  return { hashPassword, verifyPassword };
}

export const nativePasswords = passwordCodec((password, salt) =>
  crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256'));
export const { hashPassword } = nativePasswords;
