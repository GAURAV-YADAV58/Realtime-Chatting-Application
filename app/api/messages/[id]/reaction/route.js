import { route, json, readJson } from '@/lib/http';
import { reactToMessage } from '@/lib/chat';

// { emoji } sets or replaces your one reaction; { emoji: null } removes it.
export const PUT = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  return json({ message: await reactToMessage(params.id, user.id, b.emoji ?? null) });
});
