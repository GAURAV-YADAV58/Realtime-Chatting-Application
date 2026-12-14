import { route, json, readJson, HttpError } from '@/lib/http';
import { q } from '@/lib/db';
import { verifyPassword, hashPassword, deleteOtherSessions, sessionIdOf, SESSION_COOKIE } from '@/lib/auth';
import { publicUser } from '@/lib/chat';
import { checkKeyBundle } from '@/lib/e2ee';
import { emitAll, disconnectSessions } from '@/lib/realtime';
import * as v from '@/lib/validate';

// Changing the password signs out every other device. The browser sends the private key re-encrypted
// with the new password; it must be the same key pair, or everyone's old messages would become unreadable.
export const POST = route(async ({ req, user }) => {
  const b = await readJson(req);
  if (!(await verifyPassword(String(b.currentPassword || ''), user.password_hash))) {
    throw new HttpError(400, 'Current password is incorrect.');
  }
  const next = v.password(b.newPassword, 'New password');
  const keys = b.keys == null ? null : checkKeyBundle(b.keys);
  if (keys && user.public_key && keys.publicKey !== user.public_key) {
    throw new HttpError(400, 'Your encryption key does not match. Please reload the page and try again.');
  }
  const { rows } = await q(
    `update users set password_hash = $2,
            public_key = coalesce($3, public_key), encrypted_private_key = coalesce($4, encrypted_private_key),
            key_salt = coalesce($5, key_salt), key_iv = coalesce($6, key_iv)
      where id = $1 returning *`,
    [user.id, await hashPassword(next), keys?.publicKey ?? null, keys?.encryptedPrivateKey ?? null, keys?.keySalt ?? null, keys?.keyIv ?? null],
  );
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  await deleteOtherSessions(user.id, token);
  // The other devices' open sockets were authenticated before the change: close them too.
  await disconnectSessions(user.id, { except: sessionIdOf(token) });
  if (keys && !user.public_key) emitAll('user:updated', publicUser(rows[0]));
  return json({ ok: true });
});
