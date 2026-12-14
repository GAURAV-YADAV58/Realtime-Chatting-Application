import { route, json, readJson } from '@/lib/http';
import { pinMessage } from '@/lib/chat';
import * as v from '@/lib/validate';

// { messageId } pins a message at the top of the chat for everyone; { messageId: null } unpins it.
export const PUT = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  const messageId = v.optionalId(b.messageId) ?? null;
  return json({ conversation: await pinMessage(user, params.id, messageId) });
});
