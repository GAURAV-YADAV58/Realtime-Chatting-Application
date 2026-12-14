import { route, json } from '@/lib/http';
import { q } from '@/lib/db';
import { publicUser, blockedIds } from '@/lib/chat';

// Everyone you can start a chat with, alphabetical; ?q= filters by name or email.
export const GET = route(async ({ req, user }) => {
  const search = (req.nextUrl.searchParams.get('q') || '').trim().slice(0, 100);
  const [{ rows }, blocked] = await Promise.all([
    q(
      `select * from users
       where id <> $1
         and ($2 = '' or (first_name || ' ' || last_name) ilike '%' || $2 || '%' or email ilike '%' || $2 || '%')
       order by lower(first_name), lower(last_name)
       limit 500`,
      [user.id, search],
    ),
    blockedIds(user.id),
  ]);
  const mine = new Set(blocked);
  return json({ users: rows.map((u) => ({ ...publicUser(u), blockedByMe: mine.has(u.id) })) });
});
