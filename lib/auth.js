import crypto from 'node:crypto';
import { q } from './db.js';

export const SESSION_COOKIE = 'chat_session';
export const SESSION_DAYS = 30;

const scrypt = (password, salt) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key))),
  );

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const key = await scrypt(password, Buffer.from(salt, 'hex'));
  const expected = Buffer.from(hash, 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(key, expected);
}

const sha256 = (token) => crypto.createHash('sha256').update(token).digest('hex');

// The id a session is stored under. Sockets remember it so signing out can close exactly that device's sockets.
export const sessionIdOf = (token) => (token ? sha256(token) : null);

export async function createSession(userId, userAgent = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(
    `insert into sessions (id, user_id, user_agent, expires_at)
     values ($1, $2, $3, now() + make_interval(days => $4))`,
    [sha256(token), userId, String(userAgent).slice(0, 300), SESSION_DAYS],
  );
  return token;
}

export async function userFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  const { rows } = await q(
    `select u.* from sessions s join users u on u.id = s.user_id
     where s.id = $1 and s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] || null;
}

export async function deleteSession(token) {
  if (token) await q('delete from sessions where id = $1', [sha256(token)]);
}

export async function deleteOtherSessions(userId, keepToken) {
  await q('delete from sessions where user_id = $1 and id <> $2', [userId, sha256(keepToken || '')]);
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env.INSECURE_COOKIES !== '1',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  };
}

// For the Socket.IO handshake, which only has the raw Cookie header.
export function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// The end-to-end key bundle as the browser stored it (the private key is encrypted with the password), or null.
export function keyBundle(u) {
  if (!u.public_key) return null;
  return { publicKey: u.public_key, encryptedPrivateKey: u.encrypted_private_key, keySalt: u.key_salt, keyIv: u.key_iv };
}
