import { route, json } from '@/lib/http';
import { hideMessage } from '@/lib/chat';

// Delete for me: only you stop seeing it, on all your devices.
export const POST = route(async ({ user, params }) => {
  await hideMessage(params.id, user.id);
  return json({ ok: true });
});
