import { route, json, readJson } from '@/lib/http';
import { checkLockCode } from '@/lib/chat-lock';

// Opens the Locked folder in the browser. 10 tries per 15 minutes (lib/chat-lock.js).
export const POST = route(async ({ req, user }) => {
  const b = await readJson(req);
  await checkLockCode(user, b.code);
  return json({ ok: true });
});
