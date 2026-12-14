import { route, json } from '@/lib/http';
import { requireMember, mediaMessages } from '@/lib/chat';

// For the Media / Files / Links tabs: the browser decrypts and sorts them.
export const GET = route(async ({ user, params }) => {
  const member = await requireMember(params.id, user.id);
  return json({ messages: await mediaMessages(params.id, user.id, member.cleared_message_id) });
});
