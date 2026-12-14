import { route, json } from '@/lib/http';
import { clearChat } from '@/lib/chat';

export const POST = route(async ({ user, params }) => json({ conversation: await clearChat(user.id, params.id) }));
