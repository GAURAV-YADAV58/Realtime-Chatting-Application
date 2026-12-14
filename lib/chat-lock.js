import { HttpError } from './errors.js';
import { verifyPassword } from './auth.js';
import { isLimited, clearLimit } from './rate-limit.js';

// The secret code for locked chats is hashed like a password (scrypt) and guessing is rate-limited per person,
// whichever route checks it (open the folder, change the code, remove the code).
export function lockCode(value, label = 'Secret code') {
  if (typeof value !== 'string' || value.length < 4) throw new HttpError(400, `${label} must be at least 4 characters.`);
  if (value.length > 32) throw new HttpError(400, `${label} must be at most 32 characters.`);
  return value;
}

export async function checkLockCode(user, code) {
  if (!user.chat_lock_hash) throw new HttpError(400, 'You have not set a secret code for locked chats.');
  const key = `chat-lock:${user.id}`;
  if (isLimited(key, 10, 15 * 60 * 1000)) throw new HttpError(429, 'Too many tries. Please wait 15 minutes and try again.');
  if (typeof code !== 'string' || !code || !(await verifyPassword(code, user.chat_lock_hash))) {
    throw new HttpError(400, 'That secret code is not right.');
  }
  clearLimit(key);
}
