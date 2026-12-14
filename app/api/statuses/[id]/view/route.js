import { route, json } from '@/lib/http';
import { viewStatus } from '@/lib/status';

export const POST = route(async ({ user, params }) => {
  await viewStatus(user.id, params.id);
  return json({ ok: true });
});
