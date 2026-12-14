import { route, json, readJson, HttpError, clientIp } from '@/lib/http';
import { q } from '@/lib/db';
import { verifyPassword, hashPassword, createSession, cookieOptions, keyBundle, SESSION_COOKIE } from '@/lib/auth';
import { selfUser } from '@/lib/chat';
import { isLimited, clearLimit } from '@/lib/rate-limit';
import * as v from '@/lib/validate';

// A hash to check against when the email is unknown, so a wrong email takes as long as a wrong password
// (otherwise the response time tells an attacker which emails have accounts).
let dummyHash;
const unknownUserHash = async () => (dummyHash ??= await hashPassword('not-a-real-password'));

// The answer carries the encrypted key bundle: the browser unlocks the private key with the password it still holds.
export const POST = route(
  async ({ req }) => {
    const b = await readJson(req);
    const email = v.email(b.email);
    const password = typeof b.password === 'string' ? b.password : '';
    // Limits per email *and* address: someone guessing from one place cannot lock the real owner out everywhere,
    // and one address cannot spray guesses over many accounts.
    const ip = clientIp(req);
    const key = `login:${email}:${ip}`;
    if (isLimited(key, 10, 15 * 60 * 1000) || isLimited(`login-ip:${ip}`, 50, 15 * 60 * 1000)) {
      throw new HttpError(429, 'Too many sign-in attempts. Please wait 15 minutes and try again.');
    }
    const { rows } = await q('select * from users where lower(email) = $1', [email]);
    const user = rows[0];
    const ok = await verifyPassword(password, user ? user.password_hash : await unknownUserHash());
    if (!user || !ok) {
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    clearLimit(key);
    const token = await createSession(user.id, req.headers.get('user-agent'));
    const res = json({ user: selfUser(user), keys: keyBundle(user) });
    res.cookies.set(SESSION_COOKIE, token, cookieOptions());
    return res;
  },
  { auth: false },
);
