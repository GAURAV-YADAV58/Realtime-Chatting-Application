import { route, json, readJson } from '@/lib/http';
import { requireMember, markRead } from '@/lib/chat';
import * as v from '@/lib/validate';

export const POST = route(async ({ req, user, params }) => {
  await requireMember(params.id, user.id);
  const b = await readJson(req);
  return json({ lastReadMessageId: await markRead(params.id, user.id, v.optionalId(b.messageId) ?? 0) });
});
