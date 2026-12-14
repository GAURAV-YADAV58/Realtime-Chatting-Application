import { route, json, readJson } from '@/lib/http';
import { editMessage, deleteMessage } from '@/lib/chat';

// { envelope }: your own text or file caption, re-encrypted by the browser, within 24 hours.
export const PATCH = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  return json({ message: await editMessage(params.id, user.id, b.envelope) });
});

// Delete for everyone (your own message only).
export const DELETE = route(async ({ user, params }) => {
  await deleteMessage(params.id, user.id);
  return json({ ok: true });
});
