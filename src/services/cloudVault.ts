const VAULT_CONTEXT = 'whatsapp-affiliate-mirror-cloud-vault-v1';

interface EncryptedPayload {
  v: 1;
  iv: string;
  ct: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveUserKey(uid: string): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`${uid}:${VAULT_CONTEXT}`);
  const hash = await crypto.subtle.digest('SHA-256', material);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptCookieForCloud(
  uid: string,
  plainCookie: string,
): Promise<string> {
  const key = await deriveUserKey(uid);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plainCookie.trim());
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded,
  );
  const payload: EncryptedPayload = {
    v: 1,
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(cipherBuffer)),
  };
  return JSON.stringify(payload);
}

export async function decryptCookieFromCloud(
  uid: string,
  encryptedJson: string,
): Promise<string | null> {
  if (!encryptedJson) return null;
  try {
    const parsed = JSON.parse(encryptedJson) as Partial<EncryptedPayload>;
    if (parsed.v !== 1 || !parsed.iv || !parsed.ct) return null;
    const key = await deriveUserKey(uid);
    const iv = fromBase64(parsed.iv);
    const ct = fromBase64(parsed.ct);
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv) },
      key,
      new Uint8Array(ct),
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    return null;
  }
}

export function maskCookiePreview(cookie: string): string {
  const trimmed = cookie.trim();
  if (!trimmed) return '••••';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`.slice(0, 64);
}
