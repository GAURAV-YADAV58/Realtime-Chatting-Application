import { route, json } from '@/lib/http';
import { deleteStatus } from '@/lib/status';

export const DELETE = route(async ({ user, params }) => {
  await deleteStatus(user.id, params.id);
  return json({ ok: true });
});
