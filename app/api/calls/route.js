import { route, json } from '@/lib/http';
import { listCalls } from '@/lib/calls';

// My call history: the last 100 call logs from my direct chats, newest first, each with the other person.
export const GET = route(async ({ user }) => json({ calls: await listCalls(user.id) }));
