import { route, json } from '@/lib/http';
import { statusViewers } from '@/lib/status';

export const GET = route(async ({ user, params }) => json({ viewers: await statusViewers(user.id, params.id) }));
