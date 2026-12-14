import { route, json, readJson } from '@/lib/http';
import { getConversation, updateGroup } from '@/lib/chat';
import * as v from '@/lib/validate';

export const GET = route(async ({ user, params }) => json({ conversation: await getConversation(user.id, params.id) }));

// Group info (name, description: editors) and group rules (who may send, who may edit: admins only).
export const PATCH = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  const patch = {
    title: b.title === undefined ? undefined : v.text(b.title, 'Group name', { max: 80 }),
    description: b.description === undefined ? undefined : v.text(b.description, 'Description', { min: 0, max: 500 }),
    onlyAdminsSend: v.bool(b.onlyAdminsSend, 'Only admins can send'),
    onlyAdminsEdit: v.bool(b.onlyAdminsEdit, 'Only admins can edit info'),
  };
  return json({ conversation: await updateGroup(user, params.id, patch) });
});
