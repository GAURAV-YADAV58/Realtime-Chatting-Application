// 1:1 voice and video calls. The media is WebRTC, browser to browser (DTLS-SRTP), so the server never sees
// or hears a call: it only rings, relays the setup messages between the two exact sockets, decides who may
// call whom, and writes one call-log message when the call finishes. Call state lives in this process's
// memory (one app instance), which is why server.js wires the socket handlers here.
import { randomUUID } from 'node:crypto';
import { q } from './db.js';
import { getMessages, publicUser, sendMessage } from './chat.js';
import { UUID_RE } from './validate.js';

const TYPES = ['voice', 'video'];
const MAX_SIGNAL_BYTES = 64 * 1024;
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

const calls = new Map(); // callId -> call
const callOf = new Map(); // userId -> callId: one call per person, caller or callee

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const seconds = (call) => (call.acceptedAt ? Math.round((Date.now() - call.acceptedAt) / 1000) : 0);

// ---------- REST helpers (used by app/api/calls) ----------

// TURN servers for strict networks come from the environment; a broken value must not break calling,
// so anything that is not a list of {urls, username?, credential?} falls back to the public STUN server.
export function iceServers(raw = process.env.CALL_ICE_SERVERS) {
  if (!raw) return DEFAULT_ICE;
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    console.error('CALL_ICE_SERVERS is not valid JSON; using the default STUN server.');
    return DEFAULT_ICE;
  }
  const isUrls = (u) => (typeof u === 'string' && u) || (Array.isArray(u) && u.length && u.every((x) => typeof x === 'string' && x));
  const ok = Array.isArray(list) ? list.filter((s) => isObject(s) && isUrls(s.urls)) : [];
  if (!ok.length) {
    console.error('CALL_ICE_SERVERS has no usable servers; using the default STUN server.');
    return DEFAULT_ICE;
  }
  return ok.map((s) => ({
    urls: s.urls,
    ...(typeof s.username === 'string' && { username: s.username }),
    ...(typeof s.credential === 'string' && { credential: s.credential }),
  }));
}

// My call history: the last 100 call logs from direct chats I am still in, newest first,
// leaving out what I deleted for me or cleared.
export async function listCalls(userId) {
  const { rows } = await q(
    `select m.id from messages m
       join conversations c on c.id = m.conversation_id and c.type = 'direct'
       join conversation_members me on me.conversation_id = c.id and me.user_id = $1
      where m.kind = 'call' and m.deleted_at is null and m.id > me.cleared_message_id
        and not exists (select 1 from message_hidden h where h.message_id = m.id and h.user_id = $1)
      order by m.id desc limit 100`,
    [userId],
  );
  if (!rows.length) return [];
  const messages = await getMessages(rows.map((r) => r.id));
  const convIds = [...new Set(messages.map((m) => m.conversationId))];
  const { rows: others } = await q(
    `select o.conversation_id, u.* from conversation_members o join users u on u.id = o.user_id
      where o.conversation_id = any($1::uuid[]) and o.user_id <> $2`,
    [convIds, userId],
  );
  const otherBy = new Map(others.map((u) => [u.conversation_id, publicUser(u)]));
  return messages
    .filter((m) => otherBy.has(m.conversationId))
    .sort((a, b) => b.id - a.id)
    .map((message) => ({ message, conversationId: message.conversationId, other: otherBy.get(message.conversationId) }));
}

// ---------- Rules ----------

// Who is on the other end of a direct chat, or a plain-language reason why there is no call.
async function callTarget(conversationId, userId) {
  const { rows } = await q(
    `select c.type, o.user_id as other_id,
            exists (select 1 from user_blocks b
                     where (b.blocker_id = $2 and b.blocked_id = o.user_id) or (b.blocker_id = o.user_id and b.blocked_id = $2)) as blocked
       from conversations c
       join conversation_members me on me.conversation_id = c.id and me.user_id = $2
       left join conversation_members o on o.conversation_id = c.id and o.user_id <> $2
      where c.id = $1
      limit 1`,
    [conversationId, userId],
  );
  const r = rows[0];
  if (!r) return { error: 'Chat not found.' };
  if (r.type !== 'direct') return { error: 'Calls are only possible in one-to-one chats.' };
  if (!r.other_id) return { error: 'Chat not found.' };
  if (r.blocked) return { error: "You can't call this person." };
  return { otherId: r.other_id };
}

async function userRow(id) {
  const { rows } = await q('select * from users where id = $1', [id]);
  return rows[0];
}

// The call log reaches both people through message:new, like any message (unread for the callee only).
function writeLog(call, status) {
  return sendMessage({
    conversationId: call.conversationId,
    senderId: call.callerId,
    kind: 'call',
    body: JSON.stringify({ type: call.type, status, duration: call.duration || 0 }),
  }).catch((err) => console.error('call log', err));
}

// ---------- Socket handlers ----------

export function attachCalls(io, socket) {
  const userId = socket.data.userId;
  const ringMs = Number(process.env.CALL_RING_MS) || 45_000;

  // Ends a call once: both parties hear why, the busy marks go, and the log is written.
  function finish(call, reason) {
    if (call.done) return;
    call.done = true;
    clearTimeout(call.timer);
    calls.delete(call.id);
    callOf.delete(call.callerId);
    callOf.delete(call.calleeId);
    call.duration = seconds(call);
    const event = { callId: call.id, reason, duration: call.duration };
    // While ringing every device of the callee shows the call; after the answer only the one that took it.
    const to = [call.callerSocketId, call.calleeSocketId || `user:${call.calleeId}`];
    io.to(to).emit('call:ended', event);
    const status = call.acceptedAt ? 'ended' : reason === 'declined' ? 'declined' : 'missed';
    return writeLog(call, status);
  }

  // Every client event: a payload object, an acknowledgement, and errors in plain words.
  function on(event, handler) {
    socket.on(event, async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!isObject(payload)) return reply({ ok: false, error: 'That call request was not valid.' });
      try {
        reply(await handler(payload));
      } catch (err) {
        console.error(event, err);
        reply({ ok: false, error: 'Something went wrong. Please try again.' });
      }
    });
  }

  // The call this person is part of, by the id the client sent; nobody else can touch it.
  function myCall(callId) {
    if (typeof callId !== 'string' || !UUID_RE.test(callId)) return null;
    const call = calls.get(callId);
    return call && (call.callerId === userId || call.calleeId === userId) ? call : null;
  }
  const gone = { ok: false, error: 'This call has already ended.' };

  on('call:start', async ({ conversationId, type }) => {
    if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) return { ok: false, error: 'Chat not found.' };
    if (!TYPES.includes(type)) return { ok: false, error: 'Choose a voice or a video call.' };
    if (callOf.has(userId)) return { ok: false, error: 'You are already on a call.' };
    const target = await callTarget(conversationId, userId);
    if (target.error) return { ok: false, error: target.error };
    const [caller, callee] = await Promise.all([userRow(userId), userRow(target.otherId)]);
    // Checked again after the database reads: a second start from another tab may have won meanwhile.
    if (callOf.has(userId)) return { ok: false, error: 'You are already on a call.' };
    if (callOf.has(callee.id)) {
      await writeLog({ conversationId, callerId: userId, type }, 'busy');
      return { ok: false, busy: true, error: `${callee.first_name} ${callee.last_name}`.trim() + ' is on another call.' };
    }

    const call = {
      id: randomUUID(),
      conversationId,
      type,
      callerId: userId,
      calleeId: callee.id,
      callerSocketId: socket.id,
      calleeSocketId: null,
      acceptedAt: null,
      ringingSent: false,
      from: publicUser(caller),
    };
    calls.set(call.id, call);
    callOf.set(userId, call.id);
    callOf.set(callee.id, call.id);
    call.timer = setTimeout(() => finish(call, 'missed'), ringMs);
    call.timer.unref?.();
    // The caller's tab closed while the call was being set up.
    if (!socket.connected) {
      finish(call, 'disconnected');
      return gone;
    }
    // After the acknowledgement, so the caller knows the call id before "ringing" arrives.
    setImmediate(() => ring(call).catch((err) => console.error('call ring', err)));
    return { ok: true, callId: call.id };
  });

  on('call:accept', async ({ callId }) => {
    const call = myCall(callId);
    if (!call || call.calleeId !== userId) return gone;
    if (call.acceptedAt) return { ok: false, error: 'This call was already answered.' };
    clearTimeout(call.timer);
    call.acceptedAt = Date.now();
    call.calleeSocketId = socket.id;
    io.to(call.callerSocketId).emit('call:accepted', { callId: call.id });
    io.to(`user:${userId}`).except(socket.id).emit('call:ended', { callId: call.id, reason: 'answered-elsewhere', duration: 0 });
    return { ok: true };
  });

  on('call:reject', async ({ callId }) => {
    const call = myCall(callId);
    if (!call || call.calleeId !== userId) return gone;
    if (call.acceptedAt) return { ok: false, error: 'This call was already answered.' };
    await finish(call, 'declined');
    return { ok: true };
  });

  on('call:end', async ({ callId }) => {
    const call = myCall(callId);
    if (!call) return gone;
    // Hanging up before an answer: the caller cancels, the callee declines.
    const reason = call.acceptedAt ? 'ended' : call.callerId === userId ? 'cancelled' : 'declined';
    await finish(call, reason);
    return { ok: true };
  });

  on('call:signal', async ({ callId, data }) => {
    const call = myCall(callId);
    if (!call) return gone;
    if (!call.acceptedAt) return { ok: false, error: 'The call is not connected yet.' };
    const mySocket = call.callerId === userId ? call.callerSocketId : call.calleeSocketId;
    if (socket.id !== mySocket) return { ok: false, error: 'This call is on another device.' };
    if (!isObject(data) || JSON.stringify(data).length > MAX_SIGNAL_BYTES) return { ok: false, error: 'That call setup message was not valid.' };
    const peer = call.callerId === userId ? call.calleeSocketId : call.callerSocketId;
    io.to(peer).emit('call:signal', { callId: call.id, data });
    return { ok: true };
  });

  // A party whose socket drops ends the call. While ringing the callee has no single socket yet,
  // so a callee device going away does not stop the ringing on their other devices.
  socket.on('disconnect', () => {
    const call = calls.get(callOf.get(userId));
    if (call && (call.callerSocketId === socket.id || call.calleeSocketId === socket.id)) finish(call, 'disconnected');
  });

  // A device of the callee that connects while the call is still ringing rings too.
  const ringingNow = calls.get(callOf.get(userId));
  if (ringingNow && ringingNow.calleeId === userId && !ringingNow.acceptedAt) {
    socket.emit('call:incoming', incoming(ringingNow));
    if (!ringingNow.ringingSent) {
      ringingNow.ringingSent = true;
      io.to(ringingNow.callerSocketId).emit('call:ringing', { callId: ringingNow.id });
    }
  }

  // "Ringing…" only once a device of the callee actually got the call.
  async function ring(call) {
    if (call.done) return;
    io.to(`user:${call.calleeId}`).emit('call:incoming', incoming(call));
    const reached = await io.in(`user:${call.calleeId}`).fetchSockets();
    if (reached.length && !call.done && !call.ringingSent) {
      call.ringingSent = true;
      io.to(call.callerSocketId).emit('call:ringing', { callId: call.id });
    }
  }
}

function incoming(call) {
  return { callId: call.id, conversationId: call.conversationId, type: call.type, from: call.from };
}
