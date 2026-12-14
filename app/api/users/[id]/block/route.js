import { route, json } from '@/lib/http';
import { setBlocked } from '@/lib/chat';
import * as v from '@/lib/validate';

// A block stops messages both ways in your direct chat and hides each other's status.
export const PUT = route(async ({ user, params }) => {
  await setBlocked(user.id, v.uuid(params.id, 'Person'), true);
  return json({ ok: true });
});

export const DELETE = route(async ({ user, params }) => {
  await setBlocked(user.id, v.uuid(params.id, 'Person'), false);
  return json({ ok: true });
});
