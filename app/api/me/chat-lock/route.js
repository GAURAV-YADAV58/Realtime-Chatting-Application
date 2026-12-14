import { route, json, readJson, HttpError } from '@/lib/http';
import { q, tx } from '@/lib/db';
import { hashPassword } from '@/lib/auth';
import { selfUser, broadcastConversation } from '@/lib/chat';
import { lockCode, checkLockCode } from '@/lib/chat-lock';

// Set the secret code for locked chats, or change it (the current code is needed to change it).
export const PUT = route(async ({ req, user }) => {
  const b = await readJson(req);
  const code = lockCode(b.code);
  if (user.chat_lock_hash) {
    if (typeof b.currentCode !== 'string' || !b.currentCode) throw new HttpError(400, 'Enter your current secret code.');
    await checkLockCode(user, b.currentCode);
  }
  const { rows } = await q('update users set chat_lock_hash = $2 where id = $1 returning *', [user.id, await hashPassword(code)]);
  return json({ user: selfUser(rows[0]) });
});

// Remove the code: with no code there is no lock, so every locked chat opens and the folder is no longer hidden.
export const DELETE = route(async ({ req, user }) => {
  const b = await readJson(req);
  await checkLockCode(user, b.code);
  const { u, unlocked } = await tx(async (c) => {
    const { rows } = await c.query('update users set chat_lock_hash = null, hide_locked = false where id = $1 returning *', [user.id]);
    const res = await c.query('update conversation_members set locked = false where user_id = $1 and locked returning conversation_id', [user.id]);
    return { u: rows[0], unlocked: res.rows.map((r) => r.conversation_id) };
  });
  for (const id of unlocked) await broadcastConversation(id, [user.id]);
  return json({ user: selfUser(u) });
});
