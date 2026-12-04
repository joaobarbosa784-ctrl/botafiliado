import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KEY_FILE_NAME = '.affiliate-mirror.key';
const ENCRYPTION_PREFIX = 'v1';

export function maskAffiliateSecret(rawValue: string | null | undefined): string | null {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  // If rawValue is a full Cookie header (e.g. "ssid=ghy-...; _csrf=..."), extract ssid token for masking
  const ssidMatch = trimmed.match(/(?:^|;\s*)ssid=([^;]+)/i);
  const token = (ssidMatch?.[1] ?? trimmed).trim();
  if (!token) return null;

  if (token.length <= 10) {
    return `${token.slice(0, 2)}••••${token.slice(-2)}`;
  }

  return `${token.slice(0, 5)}•••••${token.slice(-5)}`;
}

function resolveKeyFilePath(databasePath: string): string | null {
  if (!databasePath || databasePath === ':memory:') {
    return null;
  }
  const dbDir = path.resolve(path.dirname(databasePath));
  const candidate = path.resolve(dbDir, KEY_FILE_NAME);
  if (candidate !== dbDir && !candidate.startsWith(dbDir + path.sep)) {
    throw new Error('Caminho inválido para chave de criptografia local.');
  }
  return candidate;
}

export function resolveEncryptionKey(databasePath: string, fallbackKey?: Buffer): Buffer {
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey, 'utf8').digest();
  }

  const keyFilePath = resolveKeyFilePath(databasePath);
  if (!keyFilePath) {
    return fallbackKey ?? crypto.randomBytes(32);
  }

  fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
  if (fs.existsSync(keyFilePath)) {
    const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFilePath, generated.toString('hex'), {
    encoding: 'utf8',
    mode: 0o600,
  });
  return generated;
}

export function encryptCredential(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENCRYPTION_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptCredential(payload: string | null | undefined, key: Buffer): string | null {
  if (!payload) return null;
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== ENCRYPTION_PREFIX) {
    return null;
  }

  try {
    const iv = Buffer.from(parts[1]!, 'hex');
    const authTag = Buffer.from(parts[2]!, 'hex');
    const ciphertext = Buffer.from(parts[3]!, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}
