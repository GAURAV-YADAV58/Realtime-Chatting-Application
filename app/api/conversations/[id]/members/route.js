import { route, json, readJson } from '@/lib/http';
import { addMembers } from '@/lib/chat';
import * as v from '@/lib/validate';

export const POST = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  return json({ conversation: await addMembers(user, params.id, v.uuidList(b.userIds, 'People')) });
});
