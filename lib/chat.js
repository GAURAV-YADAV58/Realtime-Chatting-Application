import { q, tx } from './db.js';
import { HttpError } from './errors.js';
import { emitToUsers, isOnline } from './realtime.js';
import { UUID_RE } from './validate.js';
import { checkEnvelope, parseEnvelope } from './e2ee.js';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const EDIT_WINDOW_HOURS = 24;
export const MAX_PINNED_CHATS = 3;
const AVATAR_COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#0ea5e9', '#3b82f6'];

export const randomAvatarColor = () => AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
export const imageUrl = (id) => (id ? `/api/images/${id}` : null);
const fullName = (u) => `${u.first_name} ${u.last_name}`.trim();

// What anyone may see about a person. Hidden presence shows as offline with no last seen.
export function publicUser(u) {
  return {
    id: u.id,
    firstName: u.first_name,
    lastName: u.last_name,
    name: fullName(u),
    email: u.email,
    about: u.about,
    avatarColor: u.avatar_color,
    avatarUrl: imageUrl(u.avatar_id),
    publicKey: u.public_key || null,
    online: u.hide_presence ? false : isOnline(u.id),
    lastSeenAt: u.hide_presence ? null : u.last_seen_at,
  };
}

// What you see about yourself: also your privacy and lock settings.
export function selfUser(u) {
  return {
    ...publicUser(u),
    online: true,
    hidePresence: u.hide_presence,
    readReceipts: u.read_receipts,
    hideLocked: u.hide_locked,
    hasChatLock: !!u.chat_lock_hash,
  };
}

// ---------- Messages: one shape everywhere ----------

const MESSAGE_SELECT = `
  select m.id, m.conversation_id, m.sender_id, m.kind, m.body, m.created_at, m.edited_at, m.deleted_at, m.forwarded,
         a.id as att_id, a.size_bytes,
         r.id as r_id, r.sender_id as r_sender_id, r.kind as r_kind, r.body as r_body, r.deleted_at as r_deleted_at
  from messages m
  left join attachments a on a.id = m.attachment_id
  left join messages r on r.id = m.reply_to_id`;

// A user message's body is an encrypted envelope the server cannot read; a system message is plain text,
// and so is a call log (JSON the server wrote: {type, status, duration}).
const PLAIN_KINDS = ['system', 'call'];

function shapeRow(r, reactions) {
  const deleted = !!r.deleted_at;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    senderId: r.sender_id,
    kind: r.kind,
    body: PLAIN_KINDS.includes(r.kind) ? r.body : null,
    envelope: !PLAIN_KINDS.includes(r.kind) && !deleted && r.body ? parseEnvelope(r.body) : null,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    deletedAt: r.deleted_at,
    forwarded: r.forwarded,
    attachment: r.att_id && !deleted ? { id: r.att_id, size: r.size_bytes } : null,
    replyTo:
      r.r_id && !deleted
        ? {
            id: r.r_id,
            senderId: r.r_sender_id,
            kind: r.r_kind,
            deleted: !!r.r_deleted_at,
            envelope: r.r_deleted_at || !r.r_body || PLAIN_KINDS.includes(r.r_kind) ? null : parseEnvelope(r.r_body),
          }
        : null,
    reactions: deleted ? [] : reactions,
  };
}

async function shapeRows(rows) {
  if (!rows.length) return [];
  const { rows: rx } = await q(
    'select message_id, user_id, emoji from message_reactions where message_id = any($1::bigint[]) order by created_at',
    [rows.map((r) => r.id)],
  );
  const by = new Map();
  for (const x of rx) {
    if (!by.has(x.message_id)) by.set(x.message_id, []);
    by.get(x.message_id).push({ userId: x.user_id, emoji: x.emoji });
  }
  return rows.map((r) => shapeRow(r, by.get(r.id) || []));
}

export async function getMessages(ids) {
  if (!ids.length) return [];
  const { rows } = await q(`${MESSAGE_SELECT} where m.id = any($1::bigint[]) order by m.id`, [ids]);
  return shapeRows(rows);
}

// ---------- Membership ----------

// Not a member and no such chat look the same from outside: both are "not found".
export async function requireMember(conversationId, userId) {
  if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) throw new HttpError(404, 'Chat not found.');
  const { rows } = await q(
    `select cm.role, cm.cleared_message_id, cm.pinned_at, c.type, c.only_admins_send, c.only_admins_edit
       from conversation_members cm join conversations c on c.id = cm.conversation_id
      where cm.conversation_id = $1 and cm.user_id = $2`,
    [conversationId, userId],
  );
  if (!rows[0]) throw new HttpError(404, 'Chat not found.');
  return rows[0];
}

export async function memberIds(conversationId) {
  const { rows } = await q('select user_id from conversation_members where conversation_id = $1', [conversationId]);
  return rows.map((r) => r.user_id);
}

// Who may write: not in a blocked direct chat (whichever side blocked), and only admins when the group says so.
export async function assertCanSend(conversationId, userId, member) {
  if (member.type === 'group' && member.only_admins_send && member.role !== 'admin') {
    throw new HttpError(403, 'Only admins can send messages in this group.');
  }
  if (member.type !== 'direct') return;
  const { rows } = await q(
    `select 1 from conversation_members o
       join user_blocks b on (b.blocker_id = $2 and b.blocked_id = o.user_id) or (b.blocker_id = o.user_id and b.blocked_id = $2)
      where o.conversation_id = $1 and o.user_id <> $2`,
    [conversationId, userId],
  );
  if (rows[0]) throw new HttpError(403, "You can't send messages in this chat.");
}

async function loadMessageForMember(messageId, userId) {
  const id = Number(messageId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'Message not found.');
  const { rows } = await q('select * from messages where id = $1', [id]);
  const msg = rows[0];
  if (!msg) throw new HttpError(404, 'Message not found.');
  const member = await requireMember(msg.conversation_id, userId);
  return { msg, member };
}

// ---------- Conversations ----------

// The chat list as one user sees it: their own pins, mutes, archive, lock, unread count and cleared history.
// A direct chat someone else opened stays hidden until its first message.
// strict: apply the "hidden until the first message" rule even when asking for one chat by id (pushes must not
// reveal a chat the other person cannot see yet; a person opening the chat themself may see it).
export async function listConversations(userId, onlyId = null, { strict = false } = {}) {
  const { rows } = await q(
    `select c.id, c.type, c.title, c.description, c.avatar_id, c.pinned_message_id, c.created_at, c.last_message_at,
            c.only_admins_send, c.only_admins_edit, c.invite_code,
            me.role as my_role, me.pinned_at, me.muted, me.archived, me.locked, me.cleared_message_id,
            (select count(*) from messages x
              where x.conversation_id = c.id and x.id > greatest(me.last_read_message_id, me.cleared_message_id)
                and x.sender_id is distinct from $1 and x.kind <> 'system' and x.deleted_at is null
                and not exists (select 1 from message_hidden h where h.message_id = x.id and h.user_id = $1)) as unread,
            (select x.id from messages x
              where x.conversation_id = c.id and x.id > me.cleared_message_id
                and not exists (select 1 from message_hidden h where h.message_id = x.id and h.user_id = $1)
              order by x.id desc limit 1) as last_message_id,
            case when c.type = 'direct' then (
              select case
                       when exists (select 1 from user_blocks b where b.blocker_id = $1 and b.blocked_id = o.user_id) then 'me'
                       when exists (select 1 from user_blocks b where b.blocker_id = o.user_id and b.blocked_id = $1) then 'them'
                     end
                from conversation_members o where o.conversation_id = c.id and o.user_id <> $1 limit 1)
            end as blocked
       from conversation_members me
       join conversations c on c.id = me.conversation_id
      where me.user_id = $1
        and ($2::uuid is null or c.id = $2)
        and (c.type = 'group' or c.last_message_at is not null or c.created_by = $1 or ($2::uuid is not null and not $3))
      order by me.pinned_at desc nulls last, coalesce(c.last_message_at, c.created_at) desc`,
    [userId, onlyId, strict],
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const messageIds = [...new Set(rows.flatMap((r) => [r.last_message_id, r.pinned_message_id]).filter(Boolean))];
  const [members, messages, meRow] = await Promise.all([
    q(
      `select cm.conversation_id, cm.role, cm.last_read_message_id, cm.last_delivered_message_id, u.*
         from conversation_members cm join users u on u.id = cm.user_id
        where cm.conversation_id = any($1::uuid[]) order by cm.joined_at`,
      [ids],
    ),
    getMessages(messageIds),
    q('select read_receipts from users where id = $1', [userId]),
  ]);
  const myReceipts = meRow.rows[0]?.read_receipts !== false;
  const typeBy = new Map(rows.map((r) => [r.id, r.type]));
  const membersBy = new Map();
  for (const m of members.rows) {
    if (!membersBy.has(m.conversation_id)) membersBy.set(m.conversation_id, []);
    // As in WhatsApp: in a direct chat, read receipts show only when both people have them on.
    const hideRead = m.id !== userId && typeBy.get(m.conversation_id) === 'direct' && (!myReceipts || !m.read_receipts);
    const delivered = Math.max(m.last_delivered_message_id, m.last_read_message_id);
    membersBy.get(m.conversation_id).push({
      ...publicUser(m),
      role: m.role,
      lastReadMessageId: hideRead ? 0 : m.last_read_message_id,
      lastDeliveredMessageId: delivered,
    });
  }
  const messageBy = new Map(messages.map((m) => [m.id, m]));
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    title: r.title,
    description: r.description,
    avatarUrl: imageUrl(r.avatar_id),
    createdAt: r.created_at,
    lastMessageAt: r.last_message_at,
    myRole: r.my_role,
    onlyAdminsSend: r.only_admins_send,
    onlyAdminsEdit: r.only_admins_edit,
    inviteCode: r.my_role === 'admin' ? r.invite_code : null,
    pinned: !!r.pinned_at,
    pinnedAt: r.pinned_at,
    muted: r.muted,
    archived: r.archived,
    locked: r.locked,
    clearedMessageId: r.cleared_message_id,
    blocked: r.blocked || null,
    unread: r.unread,
    lastMessage: r.last_message_id ? messageBy.get(r.last_message_id) || null : null,
    pinnedMessage: r.pinned_message_id ? messageBy.get(r.pinned_message_id) || null : null,
    members: membersBy.get(r.id) || [],
  }));
}

export async function getConversation(userId, conversationId) {
  await requireMember(conversationId, userId);
  const [conv] = await listConversations(userId, conversationId);
  return conv;
}

// Each member sees their own unread count, pins and role, so each gets their own copy.
export async function broadcastConversation(conversationId, userIds) {
  for (const id of userIds) {
    const [conv] = await listConversations(id, conversationId, { strict: true });
    if (conv) emitToUsers([id], 'conversation:upsert', conv);
  }
}

// History for one member: newest page, older (before), newer (after), or a window around one message
// (to jump to a search result or a replied message). Search runs in the browser: the server cannot read messages.
export async function listMessages(conversationId, userId, cleared, { before, after, around, limit } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const visible = `m.conversation_id = $1 and m.id > $2
    and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $3)`;
  const p = [conversationId, cleared, userId];
  if (around) {
    const id = Number(around);
    const half = 25;
    const [older, newer] = await Promise.all([
      q(`${MESSAGE_SELECT} where ${visible} and m.id <= $4 order by m.id desc limit $5`, [...p, id, half + 1]),
      q(`${MESSAGE_SELECT} where ${visible} and m.id > $4 order by m.id asc limit $5`, [...p, id, half + 1]),
    ]);
    const rows = [...older.rows.slice(0, half).reverse(), ...newer.rows.slice(0, half)];
    return { messages: await shapeRows(rows), hasMore: older.rows.length > half, hasNewer: newer.rows.length > half };
  }
  if (after) {
    const { rows } = await q(`${MESSAGE_SELECT} where ${visible} and m.id > $4 order by m.id asc limit $5`, [...p, Number(after), n + 1]);
    return { messages: await shapeRows(rows.slice(0, n)), hasMore: true, hasNewer: rows.length > n };
  }
  const cursor = before ? 'and m.id < $5' : '';
  const { rows } = await q(
    `${MESSAGE_SELECT} where ${visible} ${cursor} order by m.id desc limit $4`,
    before ? [...p, n + 1, Number(before)] : [...p, n + 1],
  );
  return { messages: await shapeRows(rows.slice(0, n).reverse()), hasMore: rows.length > n, hasNewer: false };
}

// The newest 500 user messages (text, files, GIFs, stickers), for the Media / Files / Links tabs: the server cannot see
// which ones hold a file or a link, so the browser decrypts and sorts them.
export async function mediaMessages(conversationId, userId, cleared) {
  const { rows } = await q(
    `${MESSAGE_SELECT}
      where m.conversation_id = $1 and m.id > $2 and m.deleted_at is null and m.kind not in ('system', 'call')
        and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $3)
      order by m.id desc limit 500`,
    [conversationId, cleared, userId],
  );
  return shapeRows(rows);
}

// A user message: envelope is the encrypted JSON (lib/e2ee.js checks it names every member);
// file is the already-encrypted bytes. A system message: plain body, no sender. A call log: plain body, sent by the caller.
export async function sendMessage({ conversationId, senderId = null, kind, body = null, envelope = null, file = null, replyToId = null, forwarded = false }) {
  const stored = PLAIN_KINDS.includes(kind) ? body : envelope;
  const id = await tx(async (c) => {
    let attId = null;
    if (file) {
      const { rows } = await c.query(
        `insert into attachments (conversation_id, uploader_id, file_name, mime_type, size_bytes, data)
         values ($1, $2, 'encrypted', 'application/octet-stream', $3, $4) returning id`,
        [conversationId, senderId, file.length, file],
      );
      attId = rows[0].id;
    }
    let replyTo = null;
    if (replyToId) {
      const { rows } = await c.query('select id from messages where id = $1 and conversation_id = $2', [Number(replyToId), conversationId]);
      replyTo = rows[0]?.id || null;
    }
    const { rows } = await c.query(
      `insert into messages (conversation_id, sender_id, kind, body, attachment_id, reply_to_id, forwarded)
       values ($1, $2, $3, $4, $5, $6, $7) returning id, created_at`,
      [conversationId, senderId, kind, stored, attId, replyTo, forwarded],
    );
    await c.query('update conversations set last_message_at = $2 where id = $1', [conversationId, rows[0].created_at]);
    if (senderId) {
      // Your own message is delivered to and read by you.
      await c.query(
        `update conversation_members
            set last_read_message_id = greatest(last_read_message_id, $3),
                last_delivered_message_id = greatest(last_delivered_message_id, $3)
          where conversation_id = $1 and user_id = $2`,
        [conversationId, senderId, rows[0].id],
      );
      // As in Telegram: a new message brings an archived chat back, unless it is muted.
      await c.query('update conversation_members set archived = false where conversation_id = $1 and archived and not muted', [conversationId]);
    }
    return rows[0].id;
  });
  const [message] = await getMessages([id]);
  emitToUsers(await memberIds(conversationId), 'message:new', message);
  return message;
}

export async function postUserMessage(user, conversationId, { kind, envelope, file, replyToId, forwarded }) {
  const member = await requireMember(conversationId, user.id);
  await assertCanSend(conversationId, user.id, member);
  if (!['text', 'file', 'sticker', 'gif'].includes(kind)) throw new HttpError(400, 'Unknown message type.');
  if (kind === 'file' && !file) throw new HttpError(400, 'Choose a file to send.');
  if (kind !== 'file' && file) throw new HttpError(400, 'Only file messages carry a file.');
  const sealed = checkEnvelope(envelope, await memberIds(conversationId));
  return sendMessage({ conversationId, senderId: user.id, kind, envelope: sealed, file, replyToId, forwarded: !!forwarded });
}

async function emitUpdated(messageId) {
  const [message] = await getMessages([messageId]);
  emitToUsers(await memberIds(message.conversationId), 'message:updated', message);
  return message;
}

export async function markRead(conversationId, userId, messageId) {
  const { rows } = await q(
    `update conversation_members
        set last_read_message_id = greatest(last_read_message_id,
              least($3::bigint, (select coalesce(max(id), 0) from messages where conversation_id = $1))),
            last_delivered_message_id = greatest(last_delivered_message_id,
              least($3::bigint, (select coalesce(max(id), 0) from messages where conversation_id = $1)))
      where conversation_id = $1 and user_id = $2
      returning last_read_message_id`,
    [conversationId, userId, Number(messageId) || 0],
  );
  const lastRead = rows[0]?.last_read_message_id || 0;
  const event = { conversationId, userId, messageId: lastRead };
  const { rows: people } = await q(
    `select u.id, u.read_receipts, c.type from conversation_members cm
       join users u on u.id = cm.user_id join conversations c on c.id = cm.conversation_id
      where cm.conversation_id = $1`,
    [conversationId],
  );
  const reader = people.find((p) => p.id === userId);
  // Direct chats: the other person learns you read it only when both of you have read receipts on.
  const to = people
    .filter((p) => p.id === userId || p.type !== 'direct' || (reader?.read_receipts && p.read_receipts))
    .map((p) => p.id);
  emitToUsers(to, 'conversation:read', event);
  return lastRead;
}

// Called by the socket when a message reaches a device: the sender's second (grey) tick.
export async function markDelivered(conversationId, userId, messageId) {
  const { rows } = await q(
    `update conversation_members
        set last_delivered_message_id = least($3::bigint, (select coalesce(max(id), 0) from messages where conversation_id = $1))
      where conversation_id = $1 and user_id = $2
        and last_delivered_message_id < least($3::bigint, (select coalesce(max(id), 0) from messages where conversation_id = $1))
      returning last_delivered_message_id`,
    [conversationId, userId, Number(messageId) || 0],
  );
  if (!rows[0]) return;
  emitToUsers(await memberIds(conversationId), 'conversation:delivered', { conversationId, userId, messageId: rows[0].last_delivered_message_id });
}

export async function editMessage(messageId, userId, envelope) {
  const { msg, member } = await loadMessageForMember(messageId, userId);
  if (msg.sender_id !== userId) throw new HttpError(403, 'You can only edit your own messages.');
  // An edit is a new text in the chat: the same block and only-admins rules as sending apply.
  await assertCanSend(msg.conversation_id, userId, member);
  if (msg.deleted_at || msg.kind === 'system' || !['text', 'file'].includes(msg.kind)) throw new HttpError(400, 'This message cannot be edited.');
  if (Date.now() - new Date(msg.created_at).getTime() > EDIT_WINDOW_HOURS * 3600 * 1000) {
    throw new HttpError(400, `Messages can only be edited for ${EDIT_WINDOW_HOURS} hours.`);
  }
  const sealed = checkEnvelope(envelope, await memberIds(msg.conversation_id));
  await q('update messages set body = $2, edited_at = now() where id = $1', [msg.id, sealed]);
  return emitUpdated(msg.id);
}

export async function reactToMessage(messageId, userId, emoji) {
  const { msg } = await loadMessageForMember(messageId, userId);
  if (msg.deleted_at || msg.kind === 'system') throw new HttpError(400, 'You cannot react to this message.');
  if (emoji === null || emoji === '') {
    await q('delete from message_reactions where message_id = $1 and user_id = $2', [msg.id, userId]);
  } else {
    if (typeof emoji !== 'string' || [...emoji].length > 8) throw new HttpError(400, 'Choose one emoji.');
    await q(
      `insert into message_reactions (message_id, user_id, emoji) values ($1, $2, $3)
       on conflict (message_id, user_id) do update set emoji = excluded.emoji, created_at = now()`,
      [msg.id, userId, emoji],
    );
  }
  return emitUpdated(msg.id);
}

// "Delete for me": only this person stops seeing it, on all their devices.
export async function hideMessage(messageId, userId) {
  const { msg } = await loadMessageForMember(messageId, userId);
  await q('insert into message_hidden (message_id, user_id) values ($1, $2) on conflict do nothing', [msg.id, userId]);
  emitToUsers([userId], 'message:hidden', { conversationId: msg.conversation_id, messageId: msg.id });
}

// "Delete for everyone": your own message only. The bubble stays as "This message was deleted".
export async function deleteMessage(messageId, userId) {
  const { msg } = await loadMessageForMember(messageId, userId);
  if (msg.sender_id !== userId) throw new HttpError(403, 'You can only delete your own messages for everyone.');
  if (msg.deleted_at) return;
  const unpinned = await tx(async (c) => {
    await c.query('update messages set deleted_at = now(), body = null, attachment_id = null where id = $1', [msg.id]);
    if (msg.attachment_id) await c.query('delete from attachments where id = $1', [msg.attachment_id]);
    await c.query('delete from message_reactions where message_id = $1', [msg.id]);
    const { rowCount } = await c.query('update conversations set pinned_message_id = null where pinned_message_id = $1', [msg.id]);
    return rowCount > 0;
  });
  await emitUpdated(msg.id);
  if (unpinned) await broadcastConversation(msg.conversation_id, await memberIds(msg.conversation_id));
}

export async function pinMessage(actor, conversationId, messageId) {
  // Pinning writes a line into the chat, so whoever may not send may not pin either.
  await assertCanSend(conversationId, actor.id, await requireMember(conversationId, actor.id));
  let id = null;
  if (messageId !== null && messageId !== undefined) {
    id = Number(messageId);
    const { rows } = await q(`select id from messages where id = $1 and conversation_id = $2 and deleted_at is null and kind <> 'system'`, [
      id,
      conversationId,
    ]);
    if (!rows[0]) throw new HttpError(404, 'Message not found.');
  }
  await q('update conversations set pinned_message_id = $2 where id = $1', [conversationId, id]);
  await sendMessage({ conversationId, kind: 'system', body: `${fullName(actor)} ${id ? 'pinned' : 'unpinned'} a message` });
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

// Pin, mute, archive and lock belong to the person, not to the chat.
export async function updateSettings(user, conversationId, { pinned, muted, archived, locked }) {
  const member = await requireMember(conversationId, user.id);
  if (pinned === true && archived !== true && !member.pinned_at) {
    const { rows } = await q('select count(*) as n from conversation_members where user_id = $1 and pinned_at is not null', [user.id]);
    if (rows[0].n >= MAX_PINNED_CHATS) throw new HttpError(400, `You can pin up to ${MAX_PINNED_CHATS} chats.`);
  }
  if (locked === true && !user.chat_lock_hash) throw new HttpError(400, 'Set a secret code for locked chats first (Settings › Chat lock).');
  const sets = [];
  const params = [conversationId, user.id];
  const set = (col, v) => {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  };
  // pinned_at is written once: archiving always unpins, whatever `pinned` says
  // (two assignments to one column in one UPDATE is an error in PostgreSQL).
  if (archived === true) sets.push('pinned_at = null');
  else if (typeof pinned === 'boolean') sets.push(pinned ? 'pinned_at = coalesce(pinned_at, now())' : 'pinned_at = null');
  if (typeof muted === 'boolean') set('muted', muted);
  if (typeof archived === 'boolean') set('archived', archived);
  if (typeof locked === 'boolean') set('locked', locked);
  if (sets.length) await q(`update conversation_members set ${sets.join(', ')} where conversation_id = $1 and user_id = $2`, params);
  await broadcastConversation(conversationId, [user.id]);
  return getConversation(user.id, conversationId);
}

// "Clear chat": the history before now disappears for this person only.
export async function clearChat(userId, conversationId) {
  await requireMember(conversationId, userId);
  await q(
    `update conversation_members
        set cleared_message_id = (select coalesce(max(id), 0) from messages where conversation_id = $1),
            last_read_message_id = greatest(last_read_message_id, (select coalesce(max(id), 0) from messages where conversation_id = $1))
      where conversation_id = $1 and user_id = $2`,
    [conversationId, userId],
  );
  await broadcastConversation(conversationId, [userId]);
  return getConversation(userId, conversationId);
}

// ---------- Direct chats and groups ----------

export async function openDirect(userId, otherId) {
  if (otherId === userId) throw new HttpError(400, 'You cannot start a chat with yourself.');
  const { rows: other } = await q('select id from users where id = $1', [otherId]);
  if (!other[0]) throw new HttpError(404, 'That person was not found.');
  const key = [userId, otherId].sort().join(':');
  const id = await tx(async (c) => {
    const ins = await c.query(
      `insert into conversations (type, direct_key, created_by) values ('direct', $1, $2)
       on conflict (direct_key) do nothing returning id`,
      [key, userId],
    );
    if (ins.rows[0]) {
      await c.query(`insert into conversation_members (conversation_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [
        ins.rows[0].id,
        userId,
        otherId,
      ]);
      return ins.rows[0].id;
    }
    const { rows } = await c.query('select id from conversations where direct_key = $1', [key]);
    return rows[0].id;
  });
  return getConversation(userId, id);
}

async function existingUsers(ids) {
  if (!ids.length) return [];
  const { rows } = await q('select * from users where id = any($1::uuid[])', [ids]);
  if (rows.length !== ids.length) throw new HttpError(400, 'Some of the chosen people were not found.');
  return rows;
}

export async function createGroup(creator, title, memberIdList, description = '') {
  const others = memberIdList.filter((id) => id !== creator.id);
  if (!others.length) throw new HttpError(400, 'Add at least one other person to the group.');
  await existingUsers(others);
  const id = await tx(async (c) => {
    const { rows } = await c.query(`insert into conversations (type, title, description, created_by) values ('group', $1, $2, $3) returning id`, [
      title,
      description,
      creator.id,
    ]);
    const convId = rows[0].id;
    await c.query(`insert into conversation_members (conversation_id, user_id, role) values ($1, $2, 'admin')`, [convId, creator.id]);
    await c.query(`insert into conversation_members (conversation_id, user_id, role) select $1, unnest($2::uuid[]), 'member'`, [convId, others]);
    return convId;
  });
  await sendMessage({ conversationId: id, kind: 'system', body: `${fullName(creator)} created the group "${title}"` });
  await broadcastConversation(id, [creator.id, ...others]);
  return getConversation(creator.id, id);
}

async function requireGroupAdmin(conversationId, userId) {
  const m = await requireMember(conversationId, userId);
  if (m.type !== 'group') throw new HttpError(400, 'This is not a group.');
  if (m.role !== 'admin') throw new HttpError(403, 'Only a group admin can do this.');
  return m;
}

// Name, description and photo: any member, unless the group says only admins.
async function requireInfoEditor(conversationId, userId) {
  const m = await requireMember(conversationId, userId);
  if (m.type !== 'group') throw new HttpError(400, 'This is not a group.');
  if (m.only_admins_edit && m.role !== 'admin') throw new HttpError(403, 'Only admins can change this group’s info.');
  return m;
}

export async function updateGroup(actor, conversationId, { title, description, onlyAdminsSend, onlyAdminsEdit }) {
  // Membership first, even for an empty change, so outsiders learn nothing and trigger no broadcast.
  const member = await requireMember(conversationId, actor.id);
  if (member.type !== 'group') throw new HttpError(400, 'This is not a group.');
  if (typeof onlyAdminsSend === 'boolean' || typeof onlyAdminsEdit === 'boolean') await requireGroupAdmin(conversationId, actor.id);
  if (title !== undefined || description !== undefined) await requireInfoEditor(conversationId, actor.id);
  const { rows } = await q('select title, description, only_admins_send, only_admins_edit from conversations where id = $1', [conversationId]);
  const cur = rows[0];
  const say = (body) => sendMessage({ conversationId, kind: 'system', body: `${fullName(actor)} ${body}` });
  if (title !== undefined && title !== cur.title) {
    await q('update conversations set title = $2 where id = $1', [conversationId, title]);
    await say(`renamed the group to "${title}"`);
  }
  if (description !== undefined && description !== cur.description) {
    await q('update conversations set description = $2 where id = $1', [conversationId, description]);
    await say('changed the group description');
  }
  if (typeof onlyAdminsSend === 'boolean' && onlyAdminsSend !== cur.only_admins_send) {
    await q('update conversations set only_admins_send = $2 where id = $1', [conversationId, onlyAdminsSend]);
    await say(onlyAdminsSend ? 'changed this group so only admins can send messages' : 'changed this group so all members can send messages');
  }
  if (typeof onlyAdminsEdit === 'boolean' && onlyAdminsEdit !== cur.only_admins_edit) {
    await q('update conversations set only_admins_edit = $2 where id = $1', [conversationId, onlyAdminsEdit]);
    await say(onlyAdminsEdit ? 'changed this group so only admins can edit the group info' : 'changed this group so all members can edit the group info');
  }
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

export async function setGroupAvatar(actor, conversationId, imageId) {
  await requireInfoEditor(conversationId, actor.id);
  const { rows } = await q('select avatar_id from conversations where id = $1', [conversationId]);
  await q('update conversations set avatar_id = $2 where id = $1', [conversationId, imageId]);
  if (rows[0]?.avatar_id) await q('delete from images where id = $1', [rows[0].avatar_id]);
  await sendMessage({ conversationId, kind: 'system', body: `${fullName(actor)} ${imageId ? 'changed' : 'removed'} the group photo` });
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

async function insertMembers(conversationId, ids) {
  // New members start at the moment they join (as in WhatsApp): earlier messages were encrypted only for the members of
  // that time, so a newcomer could not read them anyway. The "X added Y" line is written after this and stays visible.
  await q(
    `insert into conversation_members (conversation_id, user_id, role, last_read_message_id, last_delivered_message_id, cleared_message_id)
     select $1, u, 'member', mx, mx, mx from unnest($2::uuid[]) as u,
       (select coalesce(max(id), 0) as mx from messages where conversation_id = $1) m
     on conflict do nothing`,
    [conversationId, ids],
  );
}

export async function addMembers(actor, conversationId, ids) {
  await requireGroupAdmin(conversationId, actor.id);
  const current = new Set(await memberIds(conversationId));
  const fresh = ids.filter((id) => !current.has(id));
  if (!fresh.length) throw new HttpError(400, 'Everyone chosen is already in the group.');
  const users = await existingUsers(fresh);
  await insertMembers(conversationId, fresh);
  await sendMessage({ conversationId, kind: 'system', body: `${fullName(actor)} added ${users.map(fullName).join(', ')}` });
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

export async function setMemberRole(actor, conversationId, targetId, role) {
  await requireGroupAdmin(conversationId, actor.id);
  if (!['admin', 'member'].includes(role)) throw new HttpError(400, 'Choose admin or member.');
  const { rows } = await q('select role from conversation_members where conversation_id = $1 and user_id = $2', [conversationId, targetId]);
  if (!rows[0]) throw new HttpError(404, 'That person is not in the group.');
  if (role === 'member' && rows[0].role === 'admin') {
    const { rows: admins } = await q(`select count(*) as n from conversation_members where conversation_id = $1 and role = 'admin'`, [conversationId]);
    if (admins[0].n <= 1) throw new HttpError(400, 'A group needs at least one admin.');
  }
  await q('update conversation_members set role = $3 where conversation_id = $1 and user_id = $2', [conversationId, targetId, role]);
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

export async function removeMember(actor, conversationId, targetId) {
  const me = await requireMember(conversationId, actor.id);
  if (me.type !== 'group') throw new HttpError(400, 'This is not a group.');
  const leaving = targetId === actor.id;
  if (!leaving && me.role !== 'admin') throw new HttpError(403, 'Only a group admin can remove people.');
  const { rows: target } = await q(
    `select u.* from conversation_members cm join users u on u.id = cm.user_id where cm.conversation_id = $1 and cm.user_id = $2`,
    [conversationId, targetId],
  );
  if (!target[0]) throw new HttpError(404, 'That person is not in the group.');
  await tx(async (c) => {
    await c.query('delete from conversation_members where conversation_id = $1 and user_id = $2', [conversationId, targetId]);
    // A group always keeps an admin: if the last one leaves, the longest-standing member becomes admin.
    await c.query(
      `update conversation_members set role = 'admin'
        where conversation_id = $1
          and not exists (select 1 from conversation_members where conversation_id = $1 and role = 'admin')
          and user_id = (select user_id from conversation_members where conversation_id = $1 order by joined_at limit 1)`,
      [conversationId],
    );
  });
  const remaining = await memberIds(conversationId);
  if (remaining.length) {
    await sendMessage({
      conversationId,
      kind: 'system',
      body: leaving ? `${fullName(actor)} left the group` : `${fullName(actor)} removed ${fullName(target[0])}`,
    });
    await broadcastConversation(conversationId, remaining);
  }
  emitToUsers([targetId], 'conversation:removed', { conversationId });
}

// ---------- Invite links ----------

export async function setInvite(actor, conversationId, enabled) {
  await requireGroupAdmin(conversationId, actor.id);
  const code = enabled ? (await import('node:crypto')).randomBytes(12).toString('base64url') : null;
  await q('update conversations set invite_code = $2 where id = $1', [conversationId, code]);
  await broadcastConversation(conversationId, await memberIds(conversationId));
  return getConversation(actor.id, conversationId);
}

async function groupByInvite(code) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(code)) throw new HttpError(404, 'This invite link is not valid any more.');
  const { rows } = await q(`select * from conversations where invite_code = $1 and type = 'group'`, [code]);
  if (!rows[0]) throw new HttpError(404, 'This invite link is not valid any more.');
  return rows[0];
}

export async function invitePreview(code, userId) {
  const g = await groupByInvite(code);
  const { rows } = await q('select count(*) as n, bool_or(user_id = $2) as joined from conversation_members where conversation_id = $1', [g.id, userId]);
  return { id: g.id, title: g.title, description: g.description, avatarUrl: imageUrl(g.avatar_id), memberCount: rows[0].n, joined: !!rows[0].joined };
}

export async function joinByInvite(user, code) {
  const g = await groupByInvite(code);
  const current = await memberIds(g.id);
  if (!current.includes(user.id)) {
    await insertMembers(g.id, [user.id]);
    await sendMessage({ conversationId: g.id, kind: 'system', body: `${fullName(user)} joined using this group's invite link` });
    await broadcastConversation(g.id, await memberIds(g.id));
  }
  return getConversation(user.id, g.id);
}

// ---------- Blocking ----------

export async function setBlocked(userId, targetId, blocked) {
  if (targetId === userId) throw new HttpError(400, 'You cannot block yourself.');
  const { rows } = await q('select id from users where id = $1', [targetId]);
  if (!rows[0]) throw new HttpError(404, 'That person was not found.');
  if (blocked) await q('insert into user_blocks (blocker_id, blocked_id) values ($1, $2) on conflict do nothing', [userId, targetId]);
  else await q('delete from user_blocks where blocker_id = $1 and blocked_id = $2', [userId, targetId]);
  const { rows: conv } = await q('select id from conversations where direct_key = $1', [[userId, targetId].sort().join(':')]);
  if (conv[0]) await broadcastConversation(conv[0].id, [userId, targetId]);
}

export async function blockedIds(userId) {
  const { rows } = await q('select blocked_id from user_blocks where blocker_id = $1', [userId]);
  return rows.map((r) => r.blocked_id);
}
