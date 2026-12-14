import { q } from './db.js';
import { HttpError } from './errors.js';
import { publicUser, imageUrl } from './chat.js';
import { emitToUsers } from './realtime.js';
import { UUID_RE } from './validate.js';

// Status (stories): a text on one of these colours, or a picture with a short caption, gone after 24 hours.
export const STATUS_BACKGROUNDS = ['#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#16a34a', '#0ea5e9', '#334155'];
export const MAX_STATUS_TEXT = 700;
export const MAX_STATUS_CAPTION = 200;
export const MAX_STATUS_IMAGE_BYTES = 10 * 1024 * 1024;

// A chat two people share: a group, or a direct chat with at least one message (an opened, empty direct
// chat is still invisible to the other person, so it must not reveal anything either).
const SHARED = `select 1 from conversation_members a
                  join conversation_members b on b.conversation_id = a.conversation_id
                  join conversations c on c.id = a.conversation_id and (c.type = 'group' or c.last_message_at is not null)`;

// Who sees whose status: you see your own, and anyone's you share a chat with, unless one of you blocked
// the other. $1 is the viewer, `s` the status row.
const CAN_SEE = `(s.user_id = $1 or (
    exists (${SHARED} where a.user_id = $1 and b.user_id = s.user_id)
    and not exists (select 1 from user_blocks k
                     where (k.blocker_id = $1 and k.blocked_id = s.user_id) or (k.blocker_id = s.user_id and k.blocked_id = $1))))`;

// Everyone who can see this author's statuses, the author included: told when one is added or removed.
async function audience(authorId) {
  const { rows } = await q(
    `select distinct b.user_id from conversation_members a
       join conversation_members b on b.conversation_id = a.conversation_id
       join conversations c on c.id = a.conversation_id and (c.type = 'group' or c.last_message_at is not null)
      where a.user_id = $1 and b.user_id <> $1
        and not exists (select 1 from user_blocks k
                         where (k.blocker_id = $1 and k.blocked_id = b.user_id) or (k.blocker_id = b.user_id and k.blocked_id = $1))`,
    [authorId],
  );
  return [authorId, ...rows.map((r) => r.user_id)];
}

const changed = async (authorId) => emitToUsers(await audience(authorId), 'status:changed', { userId: authorId });

function shapeItem(r, own) {
  return {
    id: r.id,
    kind: r.kind,
    body: r.body,
    background: r.background,
    imageUrl: imageUrl(r.image_id),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    viewed: own || r.viewed,
    ...(own && { viewCount: r.view_count }),
  };
}

// Grouped by person: you first, then people with something you have not seen, then the rest; newest first in each.
export async function listStatuses(userId) {
  const { rows } = await q(
    `select s.*,
            exists (select 1 from status_views v where v.status_id = s.id and v.viewer_id = $1) as viewed,
            (select count(*) from status_views v where v.status_id = s.id) as view_count
       from statuses s
      where s.expires_at > now() and ${CAN_SEE}
      order by s.created_at, s.id`,
    [userId],
  );
  if (!rows.length) return [];
  const { rows: users } = await q('select * from users where id = any($1::uuid[])', [[...new Set(rows.map((r) => r.user_id))]]);
  const userBy = new Map(users.map((u) => [u.id, u]));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.user_id)) groups.set(r.user_id, { user: publicUser(userBy.get(r.user_id)), items: [], latest: r.created_at });
    const g = groups.get(r.user_id);
    g.items.push(shapeItem(r, r.user_id === userId));
    g.latest = r.created_at;
  }
  const list = [...groups.entries()].map(([id, g]) => ({ id, ...g, allViewed: g.items.every((i) => i.viewed) }));
  const rank = (g) => (g.id === userId ? 0 : g.allViewed ? 2 : 1);
  list.sort((a, b) => rank(a) - rank(b) || new Date(b.latest) - new Date(a.latest));
  return list.map(({ user, items, allViewed }) => ({ user, items, allViewed }));
}

export async function createStatus(userId, { kind, body = null, background = null, imageId = null }) {
  const { rows } = await q(
    `insert into statuses (user_id, kind, body, background, image_id) values ($1, $2, $3, $4, $5)
     returning *, false as viewed, 0 as view_count`,
    [userId, kind, body, background, imageId],
  );
  await changed(userId);
  return shapeItem(rows[0], true);
}

async function visibleStatus(userId, id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new HttpError(404, 'Status not found.');
  const { rows } = await q(`select s.* from statuses s where s.id = $2 and s.expires_at > now() and ${CAN_SEE}`, [userId, id]);
  if (!rows[0]) throw new HttpError(404, 'Status not found.');
  return rows[0];
}

export async function viewStatus(userId, id) {
  const s = await visibleStatus(userId, id);
  if (s.user_id === userId) return;
  const { rowCount } = await q('insert into status_views (status_id, viewer_id) values ($1, $2) on conflict do nothing', [s.id, userId]);
  // The author's view count goes up live.
  if (rowCount) emitToUsers([s.user_id], 'status:changed', { userId: s.user_id });
}

// Only the author sees who viewed a status.
export async function statusViewers(userId, id) {
  const s = await visibleStatus(userId, id);
  if (s.user_id !== userId) throw new HttpError(404, 'Status not found.');
  const { rows } = await q(
    `select v.viewed_at, u.* from status_views v join users u on u.id = v.viewer_id
      where v.status_id = $1 order by v.viewed_at desc`,
    [s.id],
  );
  return rows.map((r) => ({ user: publicUser(r), viewedAt: r.viewed_at }));
}

export async function deleteStatus(userId, id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new HttpError(404, 'Status not found.');
  const { rows } = await q('delete from statuses where id = $1 and user_id = $2 returning image_id', [id, userId]);
  if (!rows[0]) throw new HttpError(404, 'Status not found.');
  if (rows[0].image_id) await q('delete from images where id = $1', [rows[0].image_id]);
  await changed(userId);
}

// Run every hour by server.js: expired statuses and their pictures are removed for good.
export async function deleteExpiredStatuses() {
  const { rows } = await q('delete from statuses where expires_at <= now() returning image_id');
  const imageIds = rows.map((r) => r.image_id).filter(Boolean);
  if (imageIds.length) await q('delete from images where id = any($1::uuid[])', [imageIds]);
  return rows.length;
}
