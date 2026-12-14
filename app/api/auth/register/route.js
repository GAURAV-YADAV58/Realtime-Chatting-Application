import { route, json, readJson, HttpError, clientIp } from '@/lib/http';
import { q } from '@/lib/db';
import { hashPassword, createSession, cookieOptions, keyBundle, SESSION_COOKIE } from '@/lib/auth';
import { selfUser, randomAvatarColor } from '@/lib/chat';
import { checkKeyBundle } from '@/lib/e2ee';
import { isLimited } from '@/lib/rate-limit';
import * as v from '@/lib/validate';

// "password" is the sign-in secret the browser derives from the real password (docs/CONTRACT.md);
// "keys" is the end-to-end key bundle the browser made at sign-up (it can also be added later with PUT /api/me/keys).
export const POST = route(
  async ({ req }) => {
    const b = await readJson(req);
    const firstName = v.text(b.firstName, 'First name', { max: 50 });
    const lastName = v.text(b.lastName, 'Last name', { max: 50 });
    const email = v.email(b.email);
    const password = v.password(b.password);
    const keys = b.keys == null ? null : checkKeyBundle(b.keys);
    if (isLimited(`register:${clientIp(req)}`, 20, 60 * 60 * 1000)) {
      throw new HttpError(429, 'Too many sign-ups from here. Please try again later.');
    }
    const { rows: taken } = await q('select 1 from users where lower(email) = $1', [email]);
    if (taken[0]) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
    let user;
    try {
      const { rows } = await q(
        `insert into users (first_name, last_name, email, password_hash, avatar_color, public_key, encrypted_private_key, key_salt, key_iv)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
        [firstName, lastName, email, await hashPassword(password), randomAvatarColor(), keys?.publicKey ?? null,
          keys?.encryptedPrivateKey ?? null, keys?.keySalt ?? null, keys?.keyIv ?? null],
      );
      user = rows[0];
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
      throw err;
    }
    const token = await createSession(user.id, req.headers.get('user-agent'));
    const res = json({ user: selfUser(user), keys: keyBundle(user) }, 201);
    res.cookies.set(SESSION_COOKIE, token, cookieOptions());
    return res;
  },
  { auth: false },
);
