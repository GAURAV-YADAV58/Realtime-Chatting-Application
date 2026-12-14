import { route, json, readJson } from '@/lib/http';
import { q } from '@/lib/db';
import { publicUser, selfUser } from '@/lib/chat';
import { emitAll } from '@/lib/realtime';
import * as v from '@/lib/validate';

export const GET = route(async ({ user }) => json({ user: selfUser(user) }));

export const PATCH = route(async ({ req, user }) => {
  const b = await readJson(req);
  const firstName = v.text(b.firstName, 'First name', { max: 50 });
  const lastName = v.text(b.lastName, 'Last name', { max: 50 });
  const about = typeof b.about === 'string' ? v.text(b.about, 'About', { min: 0, max: 160 }) : user.about;
  const { rows } = await q(
    'update users set first_name = $2, last_name = $3, about = $4 where id = $1 returning *',
    [user.id, firstName, lastName, about],
  );
  emitAll('user:updated', publicUser(rows[0]));
  return json({ user: selfUser(rows[0]) });
});
