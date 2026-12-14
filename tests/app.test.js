// End to end: a fresh PostgreSQL (PGlite in memory), the production build of the app on a free port,
// and several users driving the REST API and the Socket.IO events. Run with `npm test` (builds first).
// Messages are end-to-end encrypted in the browser; here they are dummy envelopes, because the server
// only checks their shape and that they carry a key for exactly the chat's members.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { io } from 'socket.io-client';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let db, dbServer, app, base;
const sockets = [];

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

before(async () => {
  const dbPort = await freePort();
  db = await PGlite.create();
  dbServer = new PGLiteSocketServer({ db, port: dbPort, host: '127.0.0.1' });
  await dbServer.start();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, ['server.js', '--prod'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
      PG_POOL_MAX: '1',
      GIPHY_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server did not start:\n${log}`);
});

after(async () => {
  for (const s of sockets) s.disconnect();
  app?.kill();
  await dbServer?.stop();
  await db?.close();
});

// A tiny client that keeps its own session cookie.
function client() {
  let cookie = '';
  const call = async (method, url, body, extra = {}) => {
    const headers = { ...(cookie && { cookie }), ...extra.headers };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  };
  return {
    get: (u, e) => call('GET', u, undefined, e),
    post: (u, b, e) => call('POST', u, b, e),
    put: (u, b) => call('PUT', u, b),
    patch: (u, b) => call('PATCH', u, b),
    del: (u, b) => call('DELETE', u, b),
    get cookie() {
      return cookie;
    },
  };
}

function connect(c) {
  const socket = io(base, { transports: ['websocket'], extraHeaders: { cookie: c.cookie }, reconnection: false });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

// The next event of that name (that matches `match`, if given).
const nextEvent = (socket, name, match = () => true, ms = 5000) =>
  new Promise((resolve, reject) => {
    const on = (d) => {
      if (!match(d)) return;
      clearTimeout(t);
      socket.off(name, on);
      resolve(d);
    };
    const t = setTimeout(() => {
      socket.off(name, on);
      reject(new Error(`no ${name} event`));
    }, ms);
    socket.on(name, on);
  });

// Proof that something is NOT sent: nothing of that name (matching `match`) arrives for a while.
const noEvent = (socket, name, match = () => true, ms = 700) =>
  new Promise((resolve, reject) => {
    const on = (d) => {
      if (!match(d)) return;
      clearTimeout(t);
      socket.off(name, on);
      reject(new Error(`unexpected ${name}: ${JSON.stringify(d)}`));
    };
    const t = setTimeout(() => {
      socket.off(name, on);
      resolve();
    }, ms);
    socket.on(name, on);
  });

const b64 = (n) => randomBytes(n).toString('base64');
const keyBundle = () => ({ publicKey: b64(65), encryptedPrivateKey: b64(150), keySalt: b64(16), keyIv: b64(12) });
// A dummy envelope with a wrapped key for each of these user ids.
const env = (ids) => ({ v: 1, s: 'AAAA', iv: 'AAAA', ct: 'AAAA', keys: Object.fromEntries(ids.map((id) => [id, 'AAAA'])) });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(40)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(40)]);
const upload = (bytes, name = 'p.png', type = 'image/png', fields = {}) => {
  const form = new FormData();
  for (const [k, val] of Object.entries(fields)) form.append(k, val);
  form.append('file', new Blob([bytes], { type }), name);
  return form;
};

const asha = client();
const ravi = client();
const meera = client();
const zed = client();
let ashaUser, raviUser, meeraUser, zedUser, raviKeys, direct, group;
let ashaSocket, raviSocket, meeraSocket;
const pair = () => [ashaUser.id, raviUser.id];
const say = (c, convId, ids, extra = {}) => c.post(`/api/conversations/${convId}/messages`, { kind: 'text', envelope: env(ids), ...extra });

test('sign up and sign in carry the encryption key bundle; keys are set once', async () => {
  const ashaKeys = keyBundle();
  let r = await asha.post('/api/auth/register', { firstName: 'Asha', lastName: 'Test', email: 'asha@example.test', password: 'secret-asha-1', keys: ashaKeys });
  assert.equal(r.status, 201);
  ashaUser = r.data.user;
  assert.equal(ashaUser.name, 'Asha Test');
  assert.deepEqual(r.data.keys, ashaKeys);
  assert.equal(ashaUser.publicKey, ashaKeys.publicKey);
  assert.equal(ashaUser.password_hash, undefined, 'never sends the password hash');
  assert.equal(ashaUser.readReceipts, true);
  assert.equal(ashaUser.hasChatLock, false);

  raviKeys = keyBundle();
  raviUser = (await ravi.post('/api/auth/register', { firstName: 'Ravi', lastName: 'Test', email: 'ravi@example.test', password: 'secret-ravi-1', keys: raviKeys })).data.user;
  meeraUser = (await meera.post('/api/auth/register', { firstName: 'Meera', lastName: 'Test', email: 'meera@example.test', password: 'secret-meera-1', keys: keyBundle() })).data.user;

  // An account without keys adds them later, exactly once.
  r = await zed.post('/api/auth/register', { firstName: 'Zed', lastName: 'Test', email: 'zed@example.test', password: 'secret-zed-1' });
  assert.equal(r.status, 201);
  zedUser = r.data.user;
  assert.equal(r.data.keys, null);
  assert.deepEqual((await zed.get('/api/me/keys')).data, { keys: null });
  assert.equal((await zed.put('/api/me/keys', { keys: { ...keyBundle(), publicKey: 'not base64!' } })).status, 400);
  const zedKeys = keyBundle();
  r = await zed.put('/api/me/keys', { keys: zedKeys });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.keys, zedKeys);
  assert.equal((await zed.put('/api/me/keys', { keys: keyBundle() })).status, 409, 'a key pair is never replaced');
  assert.deepEqual((await zed.get('/api/me/keys')).data.keys, zedKeys);

  r = await client().post('/api/auth/register', { firstName: 'X', lastName: 'Y', email: 'ASHA@example.test', password: 'secret-x-123' });
  assert.equal(r.status, 409, 'email is unique, whatever its case');
  r = await client().post('/api/auth/register', { firstName: 'X', lastName: 'Y', email: 'bad-keys@example.test', password: 'secret-x-123', keys: { publicKey: 'x' } });
  assert.equal(r.status, 400, 'a broken key bundle is refused');
  r = await client().post('/api/auth/register', { firstName: 'X', lastName: 'Y', email: 'not-an-email', password: 'secret-x-123' });
  assert.equal(r.status, 400);

  r = await client().post('/api/auth/login', { email: 'asha@example.test', password: 'wrong-password' });
  assert.equal(r.status, 401);
  const again = client();
  r = await again.post('/api/auth/login', { email: 'Asha@Example.test', password: 'secret-asha-1' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.keys, ashaKeys, 'sign-in returns the bundle to unlock the private key');
  assert.equal(r.data.user.id, ashaUser.id);
  assert.equal((await again.get('/api/me')).data.user.hidePresence, false);
  await again.post('/api/auth/logout');
  assert.equal((await again.get('/api/me')).status, 401, 'signed out');
  assert.equal((await client().get('/api/me')).status, 401, 'no cookie, no access');
});

test('pages send visitors to sign in', async () => {
  const r = await client().get('/chat');
  assert.ok([302, 307].includes(r.status));
  assert.match(r.headers.get('location'), /\/login/);
  assert.equal((await client().get('/login')).status, 200);
});

test('a request from another site is refused', async () => {
  const evil = await asha.post('/api/auth/logout', {}, { headers: { origin: 'http://evil.example' } });
  assert.equal(evil.status, 403);
  assert.equal((await asha.get('/api/me')).status, 200, 'still signed in');
});

test('a socket without a session is refused', async () => {
  await assert.rejects(connect(client()), /unauthorized/);
});

test('direct chat: encrypted messages, realtime, replies, delivered and read ticks', async () => {
  raviSocket = await connect(ravi);
  ashaSocket = await connect(asha);

  let r = await asha.post('/api/conversations', { type: 'direct', userId: raviUser.id });
  assert.equal(r.status, 201);
  direct = r.data.conversation;
  assert.equal((await asha.post('/api/conversations', { type: 'direct', userId: raviUser.id })).data.conversation.id, direct.id, 'one chat per pair');
  assert.equal((await ravi.get('/api/conversations')).data.conversations.length, 0, 'hidden until the first message');

  const typing = nextEvent(raviSocket, 'typing');
  ashaSocket.emit('typing', { conversationId: direct.id, typing: true });
  assert.deepEqual(await typing, { conversationId: direct.id, userId: ashaUser.id, typing: true });

  const url = `/api/conversations/${direct.id}/messages`;
  assert.equal((await asha.post(url, { kind: 'text', body: 'plain text' })).status, 400, 'an envelope is required');
  assert.equal((await asha.post(url, { kind: 'text', envelope: { ...env(pair()), ct: '***' } })).status, 400);
  assert.equal((await asha.post(url, { kind: 'text', envelope: env([ashaUser.id]) })).status, 409, 'every member needs a key');
  assert.equal((await asha.post(url, { kind: 'text', envelope: env([...pair(), meeraUser.id]) })).status, 409, 'and nobody else');
  assert.equal((await asha.post(url, { kind: 'file', envelope: env(pair()) })).status, 400, 'a file message needs a file');
  assert.equal((await asha.post(url, { kind: 'poll', envelope: env(pair()) })).status, 400);

  const arrived = nextEvent(raviSocket, 'message:new');
  const sealed = env(pair());
  r = await asha.post(url, { kind: 'text', envelope: sealed });
  assert.equal(r.status, 201);
  const msg = await arrived;
  assert.equal(msg.id, r.data.message.id);
  assert.equal(msg.kind, 'text');
  assert.equal(msg.body, null, 'the server has no plain text');
  assert.deepEqual(msg.envelope, sealed);
  assert.equal(msg.senderId, ashaUser.id);

  const list = (await ravi.get('/api/conversations')).data.conversations;
  assert.equal(list.length, 1);
  assert.equal(list[0].unread, 1);
  assert.equal(list[0].lastMessage.id, msg.id);

  const delivered = nextEvent(ashaSocket, 'conversation:delivered');
  raviSocket.emit('delivered', { conversationId: direct.id, messageId: msg.id });
  assert.deepEqual(await delivered, { conversationId: direct.id, userId: raviUser.id, messageId: msg.id });
  raviSocket.emit('delivered', { conversationId: 'not-a-uuid', messageId: msg.id });
  const conv = (await asha.get(`/api/conversations/${direct.id}`)).data.conversation;
  assert.equal(conv.members.find((m) => m.id === raviUser.id).lastDeliveredMessageId, msg.id);
  assert.equal(conv.members.find((m) => m.id === raviUser.id).lastReadMessageId, 0);

  const receipt = nextEvent(ashaSocket, 'conversation:read');
  await ravi.post(`/api/conversations/${direct.id}/read`, { messageId: msg.id });
  assert.deepEqual(await receipt, { conversationId: direct.id, userId: raviUser.id, messageId: msg.id });
  assert.equal((await ravi.get('/api/conversations')).data.conversations[0].unread, 0);

  r = await say(ravi, direct.id, pair(), { replyToId: msg.id });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.replyTo.id, msg.id);
  assert.equal(r.data.message.replyTo.senderId, ashaUser.id);
  assert.deepEqual(r.data.message.replyTo.envelope, sealed);
  r = await say(ravi, direct.id, pair(), { forwarded: true });
  assert.equal(r.data.message.forwarded, true);

  assert.equal((await meera.get(url)).status, 404, 'outsiders cannot read');
  assert.equal((await meera.post(url, { kind: 'text', envelope: env(pair()) })).status, 404, 'or write');
});

test('history pages backwards, forwards and around a message', async () => {
  const ids = [];
  for (let i = 0; i < 55; i++) ids.push((await say(ravi, direct.id, pair())).data.message.id);
  const url = `/api/conversations/${direct.id}/messages`;
  const first = (await asha.get(url)).data;
  assert.equal(first.messages.length, 50);
  assert.equal(first.hasMore, true);
  assert.equal(first.hasNewer, false);
  assert.equal(first.messages.at(-1).id, ids.at(-1));
  const older = (await asha.get(`${url}?before=${first.messages[0].id}`)).data;
  assert.equal(older.hasMore, false);
  assert.equal(older.messages.length, 58 - 50);
  const around = (await asha.get(`${url}?around=${ids[10]}`)).data;
  assert.ok(around.messages.some((m) => m.id === ids[10]));
  assert.equal(around.hasNewer, true);
  const newer = (await asha.get(`${url}?after=${ids[50]}&limit=3`)).data;
  assert.deepEqual(newer.messages.map((m) => m.id), ids.slice(51, 54));
  assert.equal((await asha.get(`${url}?before=abc`)).status, 400);
});

test('edit, reactions, delete for me, delete for everyone, pinned message', async () => {
  const mine = (await say(asha, direct.id, pair())).data.message;

  const updated = nextEvent(raviSocket, 'message:updated', (m) => m.id === mine.id);
  const edited = { ...env(pair()), ct: 'BBBB' };
  let r = await asha.patch(`/api/messages/${mine.id}`, { envelope: edited });
  assert.equal(r.status, 200);
  assert.ok(r.data.message.editedAt);
  assert.equal(r.data.message.envelope.ct, 'BBBB');
  assert.equal((await updated).envelope.ct, 'BBBB');
  assert.equal((await ravi.patch(`/api/messages/${mine.id}`, { envelope: env(pair()) })).status, 403, 'only your own');

  r = await ravi.put(`/api/messages/${mine.id}/reaction`, { emoji: '👍' });
  assert.deepEqual(r.data.message.reactions, [{ userId: raviUser.id, emoji: '👍' }]);
  r = await ravi.put(`/api/messages/${mine.id}/reaction`, { emoji: '❤️' });
  assert.deepEqual(r.data.message.reactions, [{ userId: raviUser.id, emoji: '❤️' }], 'one reaction per person, replaced');
  await asha.put(`/api/messages/${mine.id}/reaction`, { emoji: '😂' });
  r = await ravi.put(`/api/messages/${mine.id}/reaction`, { emoji: null });
  assert.deepEqual(r.data.message.reactions, [{ userId: ashaUser.id, emoji: '😂' }]);
  assert.equal((await ravi.put(`/api/messages/${mine.id}/reaction`, { emoji: 'x'.repeat(20) })).status, 400);

  const hidden = nextEvent(raviSocket, 'message:hidden');
  assert.equal((await ravi.post(`/api/messages/${mine.id}/hide`)).status, 200);
  assert.deepEqual(await hidden, { conversationId: direct.id, messageId: mine.id });
  const raviSees = (await ravi.get(`/api/conversations/${direct.id}/messages`)).data.messages.map((m) => m.id);
  const ashaSees = (await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages.map((m) => m.id);
  assert.ok(!raviSees.includes(mine.id), 'gone for the one who hid it');
  assert.ok(ashaSees.includes(mine.id), 'still there for the other');

  const pinned = (await asha.put(`/api/conversations/${direct.id}/pin`, { messageId: mine.id })).data.conversation;
  assert.equal(pinned.pinnedMessage.id, mine.id);
  const last = (await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages.at(-1);
  assert.equal(last.kind, 'system');
  assert.equal(last.body, 'Asha Test pinned a message');

  assert.equal((await ravi.del(`/api/messages/${mine.id}`)).status, 403, 'only your own, for everyone');
  assert.equal((await asha.del(`/api/messages/${mine.id}`)).status, 200);
  const gone = (await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages.find((m) => m.id === mine.id);
  assert.ok(gone.deletedAt);
  assert.equal(gone.envelope, null);
  assert.deepEqual(gone.reactions, []);
  assert.equal((await asha.get(`/api/conversations/${direct.id}`)).data.conversation.pinnedMessage, null, 'a deleted message is unpinned');
  assert.equal((await asha.put(`/api/conversations/${direct.id}/pin`, { messageId: null })).status, 200);
});

test('encrypted attachments: bytes come back unchanged, as a download, to members only', async () => {
  const bytes = randomBytes(5000);
  const url = `/api/conversations/${direct.id}/messages`;
  let r = await asha.post(url, upload(bytes, 'blob', 'application/octet-stream', { kind: 'file', envelope: JSON.stringify(env(pair())) }));
  assert.equal(r.status, 201);
  const message = r.data.message;
  assert.equal(message.kind, 'file');
  assert.equal(message.attachment.size, 5000);
  assert.equal(message.attachment.name, undefined, 'the name is inside the encrypted payload');

  r = await ravi.get(`/api/attachments/${message.attachment.id}`);
  assert.equal(r.status, 200);
  assert.ok(Buffer.compare(r.data, bytes) === 0, 'same bytes');
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  assert.equal((await meera.get(`/api/attachments/${message.attachment.id}`)).status, 404);

  assert.equal((await asha.post(url, upload(bytes, 'blob', 'application/octet-stream', { kind: 'file' }))).status, 400, 'an envelope is required');
  const big = upload(Buffer.alloc(25 * 1024 * 1024 + 1), 'big', 'application/octet-stream', { kind: 'file', envelope: JSON.stringify(env(pair())) });
  assert.equal((await asha.post(url, big)).status, 413);

  const media = (await ravi.get(`/api/conversations/${direct.id}/media`)).data.messages;
  assert.equal(media[0].id, message.id, 'newest first');
  assert.ok(media.every((m) => m.kind !== 'system' && !m.deletedAt));
  assert.equal((await meera.get(`/api/conversations/${direct.id}/media`)).status, 404);
});

test('read receipts off: in a direct chat the other side sees no read tick', async () => {
  assert.equal((await ravi.patch('/api/me/privacy', { readReceipts: false })).data.user.readReceipts, false);
  assert.equal((await ravi.patch('/api/me/privacy', { readReceipts: 'no' })).status, 400);
  const msg = (await say(asha, direct.id, pair())).data.message;
  const silent = noEvent(ashaSocket, 'conversation:read', (e) => e.userId === raviUser.id);
  const own = nextEvent(raviSocket, 'conversation:read');
  await ravi.post(`/api/conversations/${direct.id}/read`, { messageId: msg.id });
  await silent;
  assert.equal((await own).messageId, msg.id, 'the reader’s own devices still sync');
  const seenByAsha = (await asha.get(`/api/conversations/${direct.id}`)).data.conversation;
  assert.equal(seenByAsha.members.find((m) => m.id === raviUser.id).lastReadMessageId, 0);
  assert.equal(seenByAsha.members.find((m) => m.id === raviUser.id).lastDeliveredMessageId, msg.id, 'delivered still shows');
  const seenByRavi = (await ravi.get(`/api/conversations/${direct.id}`)).data.conversation;
  assert.equal(seenByRavi.members.find((m) => m.id === raviUser.id).lastReadMessageId, msg.id);
  assert.equal(seenByRavi.members.find((m) => m.id === ashaUser.id).lastReadMessageId, 0, 'and Ravi does not see Asha’s either');
  await ravi.patch('/api/me/privacy', { readReceipts: true });
  const back = (await asha.get(`/api/conversations/${direct.id}`)).data.conversation;
  assert.equal(back.members.find((m) => m.id === raviUser.id).lastReadMessageId, msg.id);
});

test('blocking stops messages both ways', async () => {
  assert.equal((await asha.put(`/api/users/${raviUser.id}/block`)).status, 200);
  const people = (await asha.get('/api/users')).data.users;
  assert.equal(people.find((p) => p.id === raviUser.id).blockedByMe, true);
  assert.equal(people.find((p) => p.id === meeraUser.id).blockedByMe, false);
  assert.equal((await asha.get(`/api/conversations/${direct.id}`)).data.conversation.blocked, 'me');
  assert.equal((await ravi.get(`/api/conversations/${direct.id}`)).data.conversation.blocked, 'them');
  assert.equal((await say(asha, direct.id, pair())).status, 403);
  assert.equal((await say(ravi, direct.id, pair())).status, 403);
  assert.equal((await asha.put(`/api/users/${ashaUser.id}/block`)).status, 400);
  assert.equal((await asha.del(`/api/users/${raviUser.id}/block`)).status, 200);
  assert.equal((await say(ravi, direct.id, pair())).status, 201);
});

test('chat settings and the chat lock', async () => {
  // Four chats for Asha: pin three, the fourth is refused.
  const withMeera = (await asha.post('/api/conversations', { type: 'direct', userId: meeraUser.id })).data.conversation;
  const withZed = (await asha.post('/api/conversations', { type: 'direct', userId: zedUser.id })).data.conversation;
  const pins = (await asha.post('/api/conversations', { type: 'group', title: 'Pins', memberIds: [raviUser.id] })).data.conversation;
  const settings = (id, patch) => asha.patch(`/api/conversations/${id}/settings`, patch);
  for (const c of [direct, withMeera, withZed]) assert.equal((await settings(c.id, { pinned: true })).data.conversation.pinned, true);
  assert.equal((await settings(pins.id, { pinned: true })).status, 400, 'three pins at most');
  const list = (await asha.get('/api/conversations')).data.conversations;
  assert.equal(list[0].id, withZed.id, 'newest pin first');
  assert.equal((await settings(direct.id, { muted: true })).data.conversation.muted, true);
  const archived = (await settings(withMeera.id, { archived: true })).data.conversation;
  assert.equal(archived.archived, true);
  assert.equal(archived.pinned, false, 'archiving unpins');
  assert.equal((await settings(pins.id, { pinned: true })).status, 200, 'room for a pin again');
  assert.equal((await ravi.patch(`/api/conversations/${withMeera.id}/settings`, { muted: true })).status, 404);

  assert.equal((await settings(direct.id, { locked: true })).status, 400, 'a lock needs a secret code first');
  assert.equal((await asha.patch('/api/me/privacy', { hideLocked: true })).status, 400);
  assert.equal((await asha.put('/api/me/chat-lock', { code: '12' })).status, 400, 'at least 4 characters');
  let r = await asha.put('/api/me/chat-lock', { code: '1234' });
  assert.equal(r.data.user.hasChatLock, true);
  assert.equal((await asha.put('/api/me/chat-lock', { code: '5678' })).status, 400, 'changing needs the current code');
  assert.equal((await asha.put('/api/me/chat-lock', { code: '5678', currentCode: '0000' })).status, 400);
  assert.equal((await asha.put('/api/me/chat-lock', { code: '5678', currentCode: '1234' })).status, 200);
  assert.equal((await settings(direct.id, { locked: true })).data.conversation.locked, true);
  assert.equal((await asha.patch('/api/me/privacy', { hideLocked: true })).data.user.hideLocked, true);

  assert.equal((await asha.post('/api/me/chat-lock/verify', { code: '1234' })).status, 400, 'the old code no longer works');
  assert.deepEqual((await asha.post('/api/me/chat-lock/verify', { code: '5678' })).data, { ok: true });

  assert.equal((await asha.del('/api/me/chat-lock', { code: '1234' })).status, 400);
  r = await asha.del('/api/me/chat-lock', { code: '5678' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.hasChatLock, false);
  assert.equal(r.data.user.hideLocked, false);
  assert.equal((await asha.get(`/api/conversations/${direct.id}`)).data.conversation.locked, false, 'removing the code unlocks every chat');
  await settings(direct.id, { muted: false, pinned: false });

  // Guessing is limited: 10 tries per 15 minutes.
  await zed.put('/api/me/chat-lock', { code: 'right-code' });
  for (let i = 0; i < 10; i++) assert.equal((await zed.post('/api/me/chat-lock/verify', { code: `wrong-${i}` })).status, 400);
  assert.equal((await zed.post('/api/me/chat-lock/verify', { code: 'right-code' })).status, 429);
});

test('clear chat empties the history for me only', async () => {
  const before = (await ravi.get(`/api/conversations/${direct.id}/messages`)).data.messages.length;
  const conv = (await asha.post(`/api/conversations/${direct.id}/clear`)).data.conversation;
  assert.ok(conv.clearedMessageId > 0);
  assert.equal(conv.lastMessage, null);
  assert.equal(conv.unread, 0);
  assert.deepEqual((await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages, []);
  assert.equal((await ravi.get(`/api/conversations/${direct.id}/messages`)).data.messages.length, before, 'the other side keeps it');
  const next = (await say(ravi, direct.id, pair())).data.message;
  assert.deepEqual((await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages.map((m) => m.id), [next.id]);
});

test('groups: admin rules, invite links, roles, add, remove, leave, photo', async () => {
  meeraSocket = await connect(meera);
  const invited = nextEvent(meeraSocket, 'conversation:upsert', (c) => c.title === 'Team');
  let r = await asha.post('/api/conversations', { type: 'group', title: 'Team', description: 'Our team', memberIds: [raviUser.id, meeraUser.id] });
  assert.equal(r.status, 201);
  group = r.data.conversation;
  assert.equal(group.members.length, 3);
  assert.equal(group.myRole, 'admin');
  assert.equal(group.description, 'Our team');
  assert.equal((await invited).id, group.id, 'members hear about the new group at once');
  const three = [ashaUser.id, raviUser.id, meeraUser.id];
  const gurl = `/api/conversations/${group.id}`;

  assert.equal((await ravi.patch(gurl, { title: 'Ravi’s' })).data.conversation.title, 'Ravi’s', 'members edit info by default');
  assert.equal((await ravi.patch(gurl, { onlyAdminsEdit: true })).status, 403, 'only admins change the rules');
  assert.equal((await asha.patch(gurl, { onlyAdminsEdit: true, onlyAdminsSend: true })).data.conversation.onlyAdminsEdit, true);
  assert.equal((await ravi.patch(gurl, { title: 'Mine' })).status, 403, 'only admins edit info now');
  assert.equal((await ravi.patch(gurl, { description: 'x' })).status, 403);
  assert.equal((await asha.patch(gurl, { title: 'Core team' })).data.conversation.title, 'Core team');
  assert.equal((await say(ravi, group.id, three)).status, 403, 'only admins send');
  assert.equal((await say(asha, group.id, three)).status, 201);
  assert.equal((await say(asha, group.id, pair())).status, 409, 'a key for every member');
  await asha.patch(gurl, { onlyAdminsSend: false });
  assert.equal((await say(ravi, group.id, three)).status, 201);

  assert.equal((await ravi.put(`${gurl}/invite`, { enabled: true })).status, 403, 'only admins make links');
  const code = (await asha.put(`${gurl}/invite`, { enabled: true })).data.conversation.inviteCode;
  assert.match(code, /^[A-Za-z0-9_-]{8,40}$/);
  assert.equal((await ravi.get(gurl)).data.conversation.inviteCode, null, 'members do not see the link');
  r = await zed.get(`/api/invite/${code}`);
  assert.deepEqual(r.data.group, { id: group.id, title: 'Core team', description: 'Our team', avatarUrl: null, memberCount: 3, joined: false });
  r = await zed.post(`/api/invite/${code}`);
  assert.equal(r.data.conversation.members.length, 4);
  assert.equal((await zed.get(`/api/invite/${code}`)).data.group.joined, true);
  await asha.put(`${gurl}/invite`, { enabled: false });
  assert.equal((await client().get(`/api/invite/${code}`)).status, 401);
  assert.equal((await meera.get(`/api/invite/${code}`)).status, 404, 'a revoked link stops working');

  assert.equal((await meera.patch(`${gurl}/members/${raviUser.id}`, { role: 'admin' })).status, 403);
  r = await asha.patch(`${gurl}/members/${raviUser.id}`, { role: 'admin' });
  assert.equal(r.data.conversation.members.find((m) => m.id === raviUser.id).role, 'admin');
  assert.equal((await asha.patch(`${gurl}/members/${raviUser.id}`, { role: 'owner' })).status, 400);
  assert.equal((await ravi.patch(`${gurl}/members/${ashaUser.id}`, { role: 'member' })).status, 200, 'an admin dismisses another');
  assert.equal((await ravi.patch(`${gurl}/members/${raviUser.id}`, { role: 'member' })).status, 400, 'the last admin stays');

  assert.equal((await meera.del(`${gurl}/members/${zedUser.id}`)).status, 403, 'only admins remove');
  const removed = nextEvent(meeraSocket, 'conversation:removed');
  r = await ravi.del(`${gurl}/members/${meeraUser.id}`);
  assert.equal(r.data.conversation.members.length, 3);
  assert.deepEqual(await removed, { conversationId: group.id });
  assert.equal((await meera.get(`${gurl}/messages`)).status, 404);
  r = await ravi.post(`${gurl}/members`, { userIds: [meeraUser.id] });
  assert.equal(r.data.conversation.members.length, 4);
  assert.equal((await meera.get(gurl)).data.conversation.unread, 0, 'a new member starts with nothing unread');
  assert.deepEqual((await zed.del(`${gurl}/members/${zedUser.id}`)).data, { ok: true }, 'leaving');
  assert.equal((await zed.get(gurl)).status, 404);

  // Group photo: info editors only (only admins here).
  assert.equal((await asha.post(`${gurl}/avatar`, upload(PNG))).status, 403);
  r = await ravi.post(`${gurl}/avatar`, upload(PNG));
  const photo = r.data.conversation.avatarUrl;
  assert.match(photo, /^\/api\/images\//);
  assert.ok(Buffer.compare((await meera.get(photo)).data, PNG) === 0);
  assert.equal((await ravi.del(`${gurl}/avatar`)).data.conversation.avatarUrl, null);
  assert.equal((await meera.get(photo)).status, 404, 'the old photo is deleted');

  const history = (await ravi.get(`${gurl}/messages`)).data.messages.filter((m) => m.kind === 'system').map((m) => m.body);
  for (const line of [
    'Asha Test created the group "Team"',
    'Ravi Test renamed the group to "Ravi’s"',
    'Asha Test changed this group so only admins can send messages',
    "Zed Test joined using this group's invite link",
    'Ravi Test removed Meera Test',
    'Ravi Test added Meera Test',
    'Zed Test left the group',
    'Ravi Test changed the group photo',
  ]) {
    assert.ok(history.includes(line), `history has: ${line}`);
  }
});

test('profile: name and photo changes reach everyone', async () => {
  const seen = nextEvent(raviSocket, 'user:updated', (u) => u.id === ashaUser.id);
  let r = await asha.patch('/api/me', { firstName: 'Asha', lastName: 'Tester', about: 'Hello' });
  assert.equal(r.data.user.name, 'Asha Tester');
  assert.equal((await seen).about, 'Hello');

  assert.equal((await asha.post('/api/me/avatar', upload(Buffer.from('<svg onload=alert(1)>'), 'x.svg', 'image/svg+xml'))).status, 400, 'pictures only');
  const photo = nextEvent(raviSocket, 'user:updated', (u) => u.id === ashaUser.id && u.avatarUrl);
  r = await asha.post('/api/me/avatar', upload(JPEG, 'me.jpg', 'image/jpeg'));
  assert.equal(r.status, 200);
  const url = r.data.user.avatarUrl;
  assert.equal((await photo).avatarUrl, url);
  r = await ravi.get(url);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.compare(r.data, JPEG) === 0);
  assert.equal((await client().get(url)).status, 401, 'signed-in users only');
  const second = (await asha.post('/api/me/avatar', upload(PNG))).data.user.avatarUrl;
  assert.equal((await ravi.get(url)).status, 404, 'the old photo is deleted');
  assert.equal((await asha.del('/api/me/avatar')).data.user.avatarUrl, null);
  assert.equal((await ravi.get(second)).status, 404);
});

test('stickers: upload, list, save someone else’s, remove', async () => {
  assert.equal((await asha.post('/api/stickers', upload(JPEG, 's.jpg', 'image/jpeg'))).status, 400, 'PNG, WebP or GIF');
  const r = await asha.post('/api/stickers', upload(PNG));
  assert.equal(r.status, 201);
  const { imageId, url } = r.data.sticker;
  assert.deepEqual((await asha.get('/api/stickers')).data.stickers, [{ imageId, url }]);
  assert.equal((await ravi.post('/api/stickers/save', { imageId })).status, 200);
  assert.equal((await ravi.post('/api/stickers/save', { imageId: '00000000-0000-0000-0000-000000000000' })).status, 404);
  assert.deepEqual((await ravi.get('/api/stickers')).data.stickers, [{ imageId, url }]);
  assert.equal((await asha.del(`/api/stickers/${imageId}`)).status, 200);
  assert.deepEqual((await asha.get('/api/stickers')).data.stickers, []);
  assert.equal((await ravi.get('/api/stickers')).data.stickers.length, 1, 'others keep theirs');
  assert.equal((await ravi.get(url)).status, 200, 'stickers already sent still show');
});

test('GIFs are off without a GIPHY key; the media proxy only fetches GIPHY', async () => {
  assert.deepEqual((await asha.get('/api/gifs?q=cat')).data, { enabled: false, results: [] });
  assert.deepEqual((await asha.get('/api/gifs?type=stickers')).data, { enabled: false, results: [] });
  for (const u of ['http://127.0.0.1/x', 'https://media.giphy.com.evil.test/x.gif', 'https://media.giphy.com@evil.test/x.gif', 'https://evil.test/?https://media.giphy.com/']) {
    assert.equal((await asha.get(`/api/gifs/media?u=${encodeURIComponent(u)}`)).status, 400, u);
  }
  assert.equal((await client().get('/api/gifs')).status, 401);
});

test('statuses: who sees them, views, viewers, delete, expiry', async () => {
  const nina = client();
  const ninaUser = (await nina.post('/api/auth/register', { firstName: 'Nina', lastName: 'Test', email: 'nina@example.test', password: 'secret-nina-1', keys: keyBundle() })).data.user;

  assert.equal((await asha.post('/api/statuses', { kind: 'text', body: 'Hi', background: 'red' })).status, 400);
  assert.equal((await asha.post('/api/statuses', { kind: 'text', body: '', background: '#6366f1' })).status, 400);
  const changed = nextEvent(raviSocket, 'status:changed', (e) => e.userId === ashaUser.id);
  let r = await asha.post('/api/statuses', { kind: 'text', body: 'Good morning', background: '#6366f1' });
  assert.equal(r.status, 201);
  const textStatus = r.data.status;
  await changed;
  r = await asha.post('/api/statuses', upload(PNG, 'p.png', 'image/png', { body: 'Sunrise' }));
  assert.equal(r.status, 201);
  const imageStatus = r.data.status;
  assert.equal(imageStatus.kind, 'image');
  assert.equal(imageStatus.body, 'Sunrise');
  assert.ok(Buffer.compare((await ravi.get(imageStatus.imageUrl)).data, PNG) === 0);
  assert.equal((await asha.post('/api/statuses', upload(PNG, 'p.png', 'image/png', { body: 'x'.repeat(201) }))).status, 400);

  // Ravi shares a chat with Asha; Nina shares none (an opened chat with no message does not count yet).
  let groups = (await ravi.get('/api/statuses')).data.groups;
  let fromAsha = groups.find((g) => g.user.id === ashaUser.id);
  assert.deepEqual(fromAsha.items.map((i) => i.id), [textStatus.id, imageStatus.id]);
  assert.equal(fromAsha.allViewed, false);
  assert.equal(fromAsha.items[0].viewCount, undefined, 'view counts are the author’s');
  assert.deepEqual((await nina.get('/api/statuses')).data.groups, []);
  assert.equal((await nina.post(`/api/statuses/${textStatus.id}/view`)).status, 404);
  const ninaChat = (await asha.post('/api/conversations', { type: 'direct', userId: ninaUser.id })).data.conversation;
  assert.deepEqual((await nina.get('/api/statuses')).data.groups, []);
  await say(asha, ninaChat.id, [ashaUser.id, ninaUser.id]);
  assert.equal((await nina.get('/api/statuses')).data.groups[0].user.id, ashaUser.id, 'visible once they chat');

  const viewCount = nextEvent(ashaSocket, 'status:changed', (e) => e.userId === ashaUser.id);
  assert.equal((await ravi.post(`/api/statuses/${textStatus.id}/view`)).status, 200);
  await viewCount;
  await ravi.post(`/api/statuses/${imageStatus.id}/view`);
  await ravi.post(`/api/statuses/${imageStatus.id}/view`);
  fromAsha = (await ravi.get('/api/statuses')).data.groups.find((g) => g.user.id === ashaUser.id);
  assert.equal(fromAsha.allViewed, true);
  const own = (await asha.get('/api/statuses')).data.groups[0];
  assert.equal(own.user.id, ashaUser.id, 'you first');
  assert.deepEqual(own.items.map((i) => i.viewCount), [1, 1]);
  r = await asha.get(`/api/statuses/${textStatus.id}/viewers`);
  assert.deepEqual(r.data.viewers.map((v) => v.user.id), [raviUser.id]);
  assert.ok(r.data.viewers[0].viewedAt);
  assert.equal((await ravi.get(`/api/statuses/${textStatus.id}/viewers`)).status, 404, 'only the author sees viewers');

  // Order for Ravi: himself, then unseen (Meera's), then seen (Asha's).
  await ravi.post('/api/statuses', { kind: 'text', body: 'Ravi here', background: '#0ea5e9' });
  await meera.post('/api/statuses', { kind: 'text', body: 'Meera here', background: '#16a34a' });
  groups = (await ravi.get('/api/statuses')).data.groups;
  assert.deepEqual(groups.map((g) => g.user.id), [raviUser.id, meeraUser.id, ashaUser.id]);

  // A block hides statuses both ways.
  await asha.put(`/api/users/${meeraUser.id}/block`);
  assert.ok(!(await meera.get('/api/statuses')).data.groups.some((g) => g.user.id === ashaUser.id));
  assert.ok(!(await asha.get('/api/statuses')).data.groups.some((g) => g.user.id === meeraUser.id));
  await asha.del(`/api/users/${meeraUser.id}/block`);
  assert.ok((await meera.get('/api/statuses')).data.groups.some((g) => g.user.id === ashaUser.id));

  assert.equal((await ravi.del(`/api/statuses/${textStatus.id}`)).status, 404, 'only your own');
  const removed = nextEvent(raviSocket, 'status:changed', (e) => e.userId === ashaUser.id);
  assert.equal((await asha.del(`/api/statuses/${imageStatus.id}`)).status, 200);
  await removed;
  assert.equal((await ravi.get(imageStatus.imageUrl)).status, 404, 'its picture is deleted');
  fromAsha = (await ravi.get('/api/statuses')).data.groups.find((g) => g.user.id === ashaUser.id);
  assert.deepEqual(fromAsha.items.map((i) => i.id), [textStatus.id]);

  // After 24 hours a status is no longer shown.
  await db.query(`update statuses set expires_at = now() - interval '1 minute' where id = $1`, [textStatus.id]);
  assert.ok(!(await ravi.get('/api/statuses')).data.groups.some((g) => g.user.id === ashaUser.id));
  assert.equal((await ravi.post(`/api/statuses/${textStatus.id}/view`)).status, 404);
});

test('online status, last seen, and hidden presence', async () => {
  const people = (await asha.get('/api/users')).data.users;
  assert.equal(people.find((p) => p.id === raviUser.id).online, true);
  assert.equal(people.find((p) => p.id === zedUser.id).online, false);

  const offline = nextEvent(raviSocket, 'presence', (p) => p.userId === meeraUser.id && !p.online);
  meeraSocket.disconnect();
  assert.ok((await offline).lastSeenAt);

  // Meera hides her presence: everyone hears "offline, no last seen", and her coming and going is not announced.
  const hiddenEvent = nextEvent(raviSocket, 'presence', (e) => e.userId === meeraUser.id);
  assert.equal((await meera.patch('/api/me/privacy', { hidePresence: true })).data.user.hidePresence, true);
  assert.deepEqual(await hiddenEvent, { userId: meeraUser.id, online: false, lastSeenAt: null });
  const quiet = noEvent(raviSocket, 'presence', (e) => e.userId === meeraUser.id);
  meeraSocket = await connect(meera);
  await quiet;
  const meeraSeen = (await asha.get('/api/users')).data.users.find((u) => u.id === meeraUser.id);
  assert.equal(meeraSeen.online, false);
  assert.equal(meeraSeen.lastSeenAt, null);
  const stillQuiet = noEvent(raviSocket, 'presence', (e) => e.userId === meeraUser.id);
  meeraSocket.disconnect();
  await stillQuiet;

  meeraSocket = await connect(meera);
  const shown = nextEvent(raviSocket, 'presence', (e) => e.userId === meeraUser.id);
  await meera.patch('/api/me/privacy', { hidePresence: false });
  assert.equal((await shown).online, true, 'showing again tells the real state');
});

test('change password: same key pair re-wrapped, other devices signed out', async () => {
  const phone = client();
  await phone.post('/api/auth/login', { email: 'ravi@example.test', password: 'secret-ravi-1' });
  assert.equal((await ravi.post('/api/me/password', { currentPassword: 'nope', newPassword: 'secret-ravi-2' })).status, 400);
  const rewrapped = { ...raviKeys, encryptedPrivateKey: b64(150), keySalt: b64(16), keyIv: b64(12) };
  assert.equal(
    (await ravi.post('/api/me/password', { currentPassword: 'secret-ravi-1', newPassword: 'secret-ravi-2', keys: keyBundle() })).status,
    400,
    'a different key pair is refused',
  );
  assert.equal((await phone.get('/api/me')).status, 200, 'nothing changed');
  const r = await ravi.post('/api/me/password', { currentPassword: 'secret-ravi-1', newPassword: 'secret-ravi-2', keys: rewrapped });
  assert.equal(r.status, 200);
  assert.equal((await phone.get('/api/me')).status, 401, 'other devices are signed out');
  assert.equal((await ravi.get('/api/me')).status, 200, 'this device stays signed in');
  const login = await client().post('/api/auth/login', { email: 'ravi@example.test', password: 'secret-ravi-2' });
  assert.equal(login.status, 200);
  assert.deepEqual(login.data.keys, rewrapped);
});

// ---------- Fixes after the handover review (14 Dec 2026): each test guards one fixed bug. ----------

async function fresh(name) {
  const c = client();
  const r = await c.post('/api/auth/register', {
    firstName: name, lastName: 'Fix', email: `${name.toLowerCase()}.fix@example.test`, password: `secret-${name}-1`, keys: keyBundle(),
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { c, user: r.data.user };
}
const directWith = async (a, b) => (await a.c.post('/api/conversations', { type: 'direct', userId: b.user.id })).data.conversation;
const groupOf = async (admin, title, others) =>
  (await admin.c.post('/api/conversations', { type: 'group', title, memberIds: others.map((o) => o.user.id) })).data.conversation;
const ids = (conv) => conv.members.map((m) => m.id);

test('fix S1: archiving and pinning in one request does not fail; archiving wins', async () => {
  const [ann, bob] = [await fresh('Ann'), await fresh('Bob')];
  const dm = await directWith(ann, bob);
  assert.equal((await say(ann.c, dm.id, ids(dm))).status, 201);
  const r = await ann.c.patch(`/api/conversations/${dm.id}/settings`, { archived: true, pinned: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.conversation.archived, true);
  assert.equal(r.data.conversation.pinned, false, 'an archived chat is never pinned');
});

test('fix S2: a group edit checks membership first and leaks nothing', async () => {
  const [cat, dan, out] = [await fresh('Cat'), await fresh('Dan'), await fresh('Out')];
  const g = await groupOf(cat, 'Fix group', [dan]);
  const catSocket = await connect(cat.c);
  const quiet = noEvent(catSocket, 'conversation:upsert', (c) => c.id === g.id);
  assert.equal((await out.c.patch(`/api/conversations/${g.id}`, {})).status, 404);
  await quiet;
  assert.equal((await out.c.patch('/api/conversations/not-a-uuid', {})).status, 404, 'a bad id is 404, not 500');
  catSocket.disconnect();
});

test('fix S4: editing and pinning follow the same rules as sending', async () => {
  const [eve, fay] = [await fresh('Eve'), await fresh('Fay')];
  const g = await groupOf(eve, 'Admins only', [fay]);
  const m = (await say(fay.c, g.id, ids(g))).data.message;
  assert.equal((await eve.c.patch(`/api/conversations/${g.id}`, { onlyAdminsSend: true })).status, 200);
  assert.equal((await fay.c.patch(`/api/messages/${m.id}`, { envelope: env(ids(g)) })).status, 403, 'a member may not edit');
  assert.equal((await fay.c.put(`/api/conversations/${g.id}/pin`, { messageId: m.id })).status, 403, 'a member may not pin');
  assert.equal((await eve.c.put(`/api/conversations/${g.id}/pin`, { messageId: m.id })).status, 200, 'an admin may');

  const dm = await directWith(eve, fay);
  const mine = (await say(fay.c, dm.id, ids(dm))).data.message;
  assert.equal((await eve.c.put(`/api/users/${fay.user.id}/block`)).status, 200);
  assert.equal((await fay.c.patch(`/api/messages/${mine.id}`, { envelope: env(ids(dm)) })).status, 403, 'no edits into a blocked chat');
  assert.equal((await fay.c.put(`/api/conversations/${dm.id}/pin`, { messageId: mine.id })).status, 403, 'no pins in a blocked chat');
});

test('fix: a new group member starts at the moment they join (old messages were not encrypted for them)', async () => {
  const [gil, hal, ivy] = [await fresh('Gil'), await fresh('Hal'), await fresh('Ivy')];
  const g = await groupOf(gil, 'Before Ivy', [hal]);
  await say(gil.c, g.id, ids(g));
  await say(hal.c, g.id, ids(g));
  assert.equal((await gil.c.post(`/api/conversations/${g.id}/members`, { userIds: [ivy.user.id] })).status, 200);
  const seen = (await ivy.c.get(`/api/conversations/${g.id}/messages`)).data.messages;
  assert.deepEqual(seen.map((x) => x.kind), ['system'], 'only the "added" line');
  assert.match(seen[0].body, /added Ivy Fix/);
  const before = (await gil.c.get(`/api/conversations/${g.id}/messages`)).data.messages;
  assert.ok(before.filter((x) => x.kind === 'text').length === 2, 'the others keep their history');
});

test('fix S3: an empty direct chat is not pushed to the person who cannot see it yet', async () => {
  const [jon, kim] = [await fresh('Jon'), await fresh('Kim')];
  const dm = await directWith(jon, kim);
  const kimSocket = await connect(kim.c);
  const quiet = noEvent(kimSocket, 'conversation:upsert', (c) => c.id === dm.id);
  assert.equal((await jon.c.put(`/api/users/${kim.user.id}/block`)).status, 200);
  await quiet;
  kimSocket.disconnect();
});

test('fix #1: signing out closes that device’s sockets; a password change closes the other devices’ sockets', async () => {
  const lou = await fresh('Lou');
  const phone = client();
  const laptop = client();
  for (const c of [phone, laptop]) await c.post('/api/auth/login', { email: 'lou.fix@example.test', password: 'secret-Lou-1' });
  const [s1, s2, s3] = [await connect(lou.c), await connect(phone), await connect(laptop)];
  const phoneClosed = new Promise((resolve) => s2.on('disconnect', resolve));
  assert.equal((await phone.post('/api/auth/logout')).status, 200);
  await phoneClosed;
  assert.equal(s1.connected && s3.connected, true, 'other devices stay connected after one signs out');

  const laptopClosed = new Promise((resolve) => s3.on('disconnect', resolve));
  const r = await lou.c.post('/api/me/password', { currentPassword: 'secret-Lou-1', newPassword: 'secret-Lou-2' });
  assert.equal(r.status, 200);
  await laptopClosed;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(s1.connected, true, 'the device that changed the password stays connected');
  s1.disconnect();
});

test('fix #4/S6: sign-in limits use the real client address, not headers a client can send', async () => {
  const max = await fresh('Max');
  for (let i = 0; i < 10; i++) {
    const r = await client().post(
      '/api/auth/login',
      { email: 'max.fix@example.test', password: 'wrong-password' },
      { headers: { 'x-client-ip': `10.0.0.${i}`, 'x-forwarded-for': `10.0.1.${i}` } },
    );
    assert.equal(r.status, 401);
  }
  const blocked = await client().post('/api/auth/login', { email: 'max.fix@example.test', password: 'secret-Max-1' }, { headers: { 'x-client-ip': '10.9.9.9' } });
  assert.equal(blocked.status, 429, 'spoofed addresses do not reset the limit');
  const unknown = await client().post('/api/auth/login', { email: 'nobody.fix@example.test', password: 'whatever-1' });
  assert.equal(unknown.status, 401, 'an unknown email answers like a wrong password');
  assert.ok(max.user.id);
});

test('fix S7: database TLS verifies the certificate unless explicitly told not to', async () => {
  const { sslOption } = await import('../lib/db.js');
  assert.deepEqual(sslOption('require'), { rejectUnauthorized: true });
  assert.deepEqual(sslOption('no-verify'), { rejectUnauthorized: false });
  assert.equal(sslOption(undefined), undefined);
});
