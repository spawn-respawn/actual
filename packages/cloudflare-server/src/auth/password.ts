import {
  argon2dAsync,
  argon2iAsync,
  argon2idAsync,
} from '@noble/hashes/argon2';
import bcrypt from 'bcryptjs';

const encoder = new TextEncoder();
const PBKDF2_PREFIX = 'pbkdf2-sha256$';
const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

export function isValidPassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= 1024
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const iterations = PBKDF2_ITERATIONS;
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations,
    },
    keyMaterial,
    KEY_BYTES * 8,
  );
  return `${PBKDF2_PREFIX}${iterations}$${encodeBase64(salt)}$${encodeBase64(
    new Uint8Array(bits),
  )}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<{ valid: boolean; needsUpgrade: boolean }> {
  if (typeof stored !== 'string' || stored.length === 0) {
    return { valid: false, needsUpgrade: false };
  }
  if (stored.startsWith(PBKDF2_PREFIX)) {
    const [iterationsText, saltText, hashText] = stored
      .slice(PBKDF2_PREFIX.length)
      .split('$');
    const iterations = Number(iterationsText);
    if (
      !Number.isSafeInteger(iterations) ||
      iterations < 1 ||
      iterations > 10_000_000 ||
      !saltText ||
      !hashText
    ) {
      return { valid: false, needsUpgrade: false };
    }
    try {
      const salt = decodeBase64(saltText);
      const expected = decodeBase64(hashText);
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        encoder.encode(password),
        'PBKDF2',
        false,
        ['deriveBits'],
      );
      const bits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt,
          iterations,
        },
        keyMaterial,
        expected.length * 8,
      );
      return {
        valid: timingSafeEqual(new Uint8Array(bits), expected),
        needsUpgrade: false,
      };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  if (stored.startsWith('$argon2')) {
    try {
      const valid = await verifyArgon2(password, stored);
      return { valid, needsUpgrade: valid };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  if (stored.startsWith('$2')) {
    try {
      const valid = await bcrypt.compare(password, stored);
      return { valid, needsUpgrade: valid };
    } catch {
      return { valid: false, needsUpgrade: false };
    }
  }

  return { valid: false, needsUpgrade: false };
}

async function verifyArgon2(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split('$');
  // ['', algorithm, version, params, salt, hash]
  if (parts.length !== 6) return false;
  const algorithm = parts[1];
  const versionText = parts[2];
  const params = Object.fromEntries(
    parts[3].split(',').map(part => {
      const [key, value] = part.split('=');
      return [key, Number(value)];
    }),
  );
  const version = Number(versionText.replace(/^v=/, ''));
  const salt = decodeBase64(parts[4]);
  const expected = decodeBase64(parts[5]);
  const t = params.t;
  const m = params.m;
  const p = params.p;
  if (
    !Number.isSafeInteger(t) ||
    !Number.isSafeInteger(m) ||
    !Number.isSafeInteger(p) ||
    t < 1 ||
    m < 8 ||
    p < 1 ||
    expected.length === 0
  ) {
    return false;
  }
  const options = {
    t,
    m,
    p,
    version: version === 16 ? 0x10 : 0x13,
    dkLen: expected.length,
  };
  const actual =
    algorithm === 'argon2id'
      ? await argon2idAsync(password, salt, options)
      : algorithm === 'argon2i'
        ? await argon2iAsync(password, salt, options)
        : algorithm === 'argon2d'
          ? await argon2dAsync(password, salt, options)
          : null;
  return actual !== null && timingSafeEqual(actual, expected);
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function encodeBase64(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    '=',
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
