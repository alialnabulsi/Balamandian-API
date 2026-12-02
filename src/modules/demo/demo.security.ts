import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const nonceLength = 12;
const tagLength = 16;

export function demoVisitorHash(token: string) {
  return createHash('sha256').update(token).digest();
}

export function encryptDemoPassword(
  key: Buffer,
  userId: string,
  password: string,
) {
  if (!password) throw new Error('A demo password is required.');
  const nonce = randomBytes(nonceLength);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(password, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

export function decryptDemoPassword(
  key: Buffer,
  userId: string,
  value: Buffer,
) {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    value.subarray(0, nonceLength),
    {
      authTagLength: tagLength,
    },
  );
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(value.subarray(nonceLength, nonceLength + tagLength));
  return Buffer.concat([
    decipher.update(value.subarray(nonceLength + tagLength)),
    decipher.final(),
  ]).toString('utf8');
}
