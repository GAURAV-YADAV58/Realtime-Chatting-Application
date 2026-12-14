import { route, json, readJson } from '@/lib/http';
import { updateSettings } from '@/lib/chat';
import * as v from '@/lib/validate';

// Your own pin, mute, archive and lock for this chat.
export const PATCH = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  const patch = {
    pinned: v.bool(b.pinned, 'Pin'),
    muted: v.bool(b.muted, 'Mute'),
    archived: v.bool(b.archived, 'Archive'),
    locked: v.bool(b.locked, 'Lock'),
  };
  return json({ conversation: await updateSettings(user, params.id, patch) });
});
