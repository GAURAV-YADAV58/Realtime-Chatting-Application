import { route, json, readJson, HttpError } from '@/lib/http';
import { setInvite } from '@/lib/chat';

// { enabled: true } makes a new invite link (the old one stops working); { enabled: false } turns links off.
export const PUT = route(async ({ req, user, params }) => {
  const b = await readJson(req);
  if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'Choose to turn the invite link on or off.');
  return json({ conversation: await setInvite(user, params.id, b.enabled) });
});
