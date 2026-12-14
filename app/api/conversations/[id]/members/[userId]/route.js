import { route, json, readJson } from '@/lib/http';
import { removeMember, setMemberRole, getConversation } from '@/lib/chat';
import * as v from '@/lib/validate';

// { role: "admin" | "member" }: make or dismiss a group admin (admins only; the last admin stays).
export const PATCH = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  return json({ conversation: await setMemberRole(user, params.id, v.uuid(params.userId, 'Person'), b.role) });
});

// Your own id leaves the group ({ ok: true }); another member's id removes them (admins only, { conversation }).
export const DELETE = route(async ({ user, params }) => {
  const targetId = v.uuid(params.userId, 'Person');
  await removeMember(user, params.id, targetId);
  if (targetId === user.id) return json({ ok: true });
  return json({ conversation: await getConversation(user.id, params.id) });
});
