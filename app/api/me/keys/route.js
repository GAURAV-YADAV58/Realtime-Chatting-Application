import { route, json, readJson, HttpError } from '@/lib/http';
import { q } from '@/lib/db';
import { keyBundle } from '@/lib/auth';
import { publicUser } from '@/lib/chat';
import { checkKeyBundle } from '@/lib/e2ee';
import { emitAll } from '@/lib/realtime';

export const GET = route(async ({ user }) => json({ keys: keyBundle(user) }));

// Set once (an account made before encryption, or a sign-up that could not send them). Replacing a key pair
// would make every message sent to the old key unreadable, so a second PUT is refused.
export const PUT = route(async ({ req, user }) => {
  const b = await readJson(req);
  const keys = checkKeyBundle(b.keys);
  const { rows } = await q(
    `update users set public_key = $2, encrypted_private_key = $3, key_salt = $4, key_iv = $5
      where id = $1 and public_key is null returning *`,
    [user.id, keys.publicKey, keys.encryptedPrivateKey, keys.keySalt, keys.keyIv],
  );
  if (!rows[0]) throw new HttpError(409, 'Your encryption keys are already set.');
  // Others need the new public key to write to this person.
  emitAll('user:updated', publicUser(rows[0]));
  return json({ keys: keyBundle(rows[0]) });
});
