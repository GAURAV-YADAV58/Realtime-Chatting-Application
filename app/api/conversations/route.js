import { route, json, readJson, HttpError } from '@/lib/http';
import { listConversations, openDirect, createGroup } from '@/lib/chat';
import * as v from '@/lib/validate';

export const GET = route(async ({ user }) => json({ conversations: await listConversations(user.id) }));

// { type: "direct", userId } opens (or reuses) a one-to-one chat;
// { type: "group", title, memberIds, description? } creates a group with you as admin.
export const POST = route(async ({ req, user }) => {
  const b = await readJson(req);
  if (b.type === 'direct') {
    return json({ conversation: await openDirect(user.id, v.uuid(b.userId, 'Person')) }, 201);
  }
  if (b.type === 'group') {
    const title = v.text(b.title, 'Group name', { max: 80 });
    const ids = v.uuidList(b.memberIds, 'Members');
    const description = b.description == null ? '' : v.text(b.description, 'Description', { min: 0, max: 500 });
    return json({ conversation: await createGroup(user, title, ids, description) }, 201);
  }
  throw new HttpError(400, 'Choose a direct chat or a group.');
});
