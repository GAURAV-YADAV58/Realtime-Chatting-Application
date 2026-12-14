import { route, json } from '@/lib/http';
import { invitePreview, joinByInvite } from '@/lib/chat';

export const GET = route(async ({ user, params }) => json({ group: await invitePreview(params.code, user.id) }));

export const POST = route(async ({ user, params }) => json({ conversation: await joinByInvite(user, params.code) }));
