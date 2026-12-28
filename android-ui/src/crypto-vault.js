function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

async function deriveAesKey(masterPassword, saltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(masterPassword),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptVaultPayload(masterPassword, items) {
  if (!masterPassword || masterPassword.length < 4) {
    throw new Error('主密码至少需要 4 位字符');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(masterPassword, salt);
  const plainBytes = new TextEncoder().encode(JSON.stringify({ v: 1, items }));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
  return {
    alg: 'AES-256-GCM/PBKDF2-SHA256',
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(cipherBuf)),
    updatedAt: Date.now()
  };
}

export async function decryptVaultPayload(masterPassword, envelope) {
  if (!envelope || !envelope.ct || !envelope.salt || !envelope.iv) {
    throw new Error('密文结构无效');
  }
  try {
    const salt = b64ToBytes(envelope.salt);
    const iv = b64ToBytes(envelope.iv);
    const ct = b64ToBytes(envelope.ct);
    const key = await deriveAesKey(masterPassword, salt);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    throw new Error('主密码不正确或密文已损坏');
  }
}
