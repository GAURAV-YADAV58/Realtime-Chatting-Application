import { route, json, readJson, HttpError } from '@/lib/http';
import { q } from '@/lib/db';
import { selfUser } from '@/lib/chat';
import { emitAll, isOnline } from '@/lib/realtime';
import * as v from '@/lib/validate';

export const PATCH = route(async ({ req, user }) => {
  const b = await readJson(req);
  const hidePresence = v.bool(b.hidePresence, 'Hide online status');
  const readReceipts = v.bool(b.readReceipts, 'Read receipts');
  const hideLocked = v.bool(b.hideLocked, 'Hide locked chats');
  if (hideLocked && !user.chat_lock_hash) throw new HttpError(400, 'Set a secret code for locked chats first.');
  const { rows } = await q(
    `update users set hide_presence = coalesce($2, hide_presence), read_receipts = coalesce($3, read_receipts),
            hide_locked = coalesce($4, hide_locked)
      where id = $1 returning *`,
    [user.id, hidePresence ?? null, readReceipts ?? null, hideLocked ?? null],
  );
  const u = rows[0];
  // Hiding goes out as "offline, no last seen"; showing again tells everyone the real state.
  if (u.hide_presence !== user.hide_presence) {
    emitAll('presence', u.hide_presence
      ? { userId: u.id, online: false, lastSeenAt: null }
      : { userId: u.id, online: isOnline(u.id), lastSeenAt: u.last_seen_at });
  }
  return json({ user: selfUser(u) });
});
