// Voice and video calls end to end: a fresh PostgreSQL (PGlite in memory), the production build on a free port,
// and several people ringing, answering and hanging up over Socket.IO. The media itself is WebRTC between
// browsers, so here the "signals" are dummy objects: the server only relays them to the exact peer socket.
// The ring timeout is 1.5 s (CALL_RING_MS) so a missed call does not take 45 s.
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
import { iceServers } from '../lib/calls.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
      CALL_RING_MS: '1500',
      CALL_ICE_SERVERS: '',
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
  const call = async (method, url, body) => {
    const headers = { ...(cookie && { cookie }) };
    let payload;
    if (body !== undefined) {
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
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b),
    put: (u, b) => call('PUT', u, b),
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

// Emit with an acknowledgement and wait for the answer.
const ask = (socket, event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (n) => randomBytes(n).toString('base64');
const keyBundle = () => ({ publicKey: b64(65), encryptedPrivateKey: b64(150), keySalt: b64(16), keyIv: b64(12) });
// The call log as both people receive it: a 'call' message whose plain body is the call's JSON.
const callLog = (socket, conversationId) => nextEvent(socket, 'message:new', (m) => m.kind === 'call' && m.conversationId === conversationId);
const logBody = (m) => JSON.parse(m.body);
const unread = async (c, convId) => (await c.get(`/api/conversations/${convId}`)).data.conversation.unread;

const asha = client();
const ravi = client();
const meera = client();
const zed = client();
let ashaUser, raviUser, meeraUser, zedUser;
let ashaSocket, raviSocket, raviPhone, meeraSocket, zedSocket;
let direct, meeraRavi, ashaZed, group;

// Asha calls Ravi and Ravi answers on his first device; returns the call id.
async function answeredCall(type = 'voice') {
  const incoming = nextEvent(raviSocket, 'call:incoming');
  const accepted = nextEvent(ashaSocket, 'call:accepted');
  const r = await ask(ashaSocket, 'call:start', { conversationId: direct.id, type });
  assert.equal(r.ok, true, r.error);
  await incoming;
  assert.deepEqual(await ask(raviSocket, 'call:accept', { callId: r.callId }), { ok: true });
  await accepted;
  return r.callId;
}

test('people, chats and sockets for the calls', async () => {
  const reg = async (c, first) =>
    (await c.post('/api/auth/register', { firstName: first, lastName: 'Call', email: `${first.toLowerCase()}@calls.test`, password: `secret-${first}-1`, keys: keyBundle() })).data.user;
  ashaUser = await reg(asha, 'Asha');
  raviUser = await reg(ravi, 'Ravi');
  meeraUser = await reg(meera, 'Meera');
  zedUser = await reg(zed, 'Zed');
  direct = (await asha.post('/api/conversations', { type: 'direct', userId: raviUser.id })).data.conversation;
  meeraRavi = (await meera.post('/api/conversations', { type: 'direct', userId: raviUser.id })).data.conversation;
  ashaZed = (await asha.post('/api/conversations', { type: 'direct', userId: zedUser.id })).data.conversation;
  group = (await asha.post('/api/conversations', { type: 'group', title: 'Calls', memberIds: [raviUser.id, meeraUser.id] })).data.conversation;
  assert.ok(direct.id && meeraRavi.id && ashaZed.id && group.id);
  ashaSocket = await connect(asha);
  raviSocket = await connect(ravi);
  raviPhone = await connect(ravi);
  meeraSocket = await connect(meera);
  zedSocket = await connect(zed);
});

test('a call: ring, answer, relay the setup to the peer only, hang up, and log it for both', async () => {
  const incoming = nextEvent(raviSocket, 'call:incoming');
  const incomingPhone = nextEvent(raviPhone, 'call:incoming');
  const ringing = nextEvent(ashaSocket, 'call:ringing');
  const r = await ask(ashaSocket, 'call:start', { conversationId: direct.id, type: 'video' });
  assert.equal(r.ok, true);
  assert.match(r.callId, UUID);
  const ring = await incoming;
  assert.equal(ring.callId, r.callId);
  assert.equal(ring.conversationId, direct.id);
  assert.equal(ring.type, 'video');
  assert.equal(ring.from.id, ashaUser.id);
  assert.equal(ring.from.name, 'Asha Call');
  assert.equal(ring.from.password_hash, undefined);
  assert.equal((await incomingPhone).callId, r.callId, 'every device of the callee rings');
  assert.deepEqual(await ringing, { callId: r.callId });

  const early = await ask(ashaSocket, 'call:signal', { callId: r.callId, data: { sdp: 'x' } });
  assert.equal(early.ok, false, 'nothing is relayed before the answer');

  const accepted = nextEvent(ashaSocket, 'call:accepted');
  const elsewhere = nextEvent(raviPhone, 'call:ended');
  assert.deepEqual(await ask(raviSocket, 'call:accept', { callId: r.callId }), { ok: true });
  assert.deepEqual(await accepted, { callId: r.callId });
  assert.deepEqual(await elsewhere, { callId: r.callId, reason: 'answered-elsewhere', duration: 0 });
  assert.equal((await ask(raviPhone, 'call:accept', { callId: r.callId })).ok, false, 'answered once only');

  // The offer goes to the answering device only, the answer back to the caller's device.
  const offer = nextEvent(raviSocket, 'call:signal');
  const notPhone = noEvent(raviPhone, 'call:signal');
  assert.deepEqual(await ask(ashaSocket, 'call:signal', { callId: r.callId, data: { sdp: { type: 'offer', sdp: 'v=0' } } }), { ok: true });
  assert.deepEqual(await offer, { callId: r.callId, data: { sdp: { type: 'offer', sdp: 'v=0' } } });
  await notPhone;
  const answer = nextEvent(ashaSocket, 'call:signal');
  assert.deepEqual(await ask(raviSocket, 'call:signal', { callId: r.callId, data: { candidate: { candidate: 'c' } } }), { ok: true });
  assert.deepEqual(await answer, { callId: r.callId, data: { candidate: { candidate: 'c' } } });

  // Bad setup messages, the other device and outsiders are all refused.
  assert.equal((await ask(ashaSocket, 'call:signal', { callId: r.callId, data: 'text' })).ok, false);
  assert.equal((await ask(ashaSocket, 'call:signal', { callId: r.callId, data: { sdp: 'x'.repeat(70 * 1024) } })).ok, false, 'at most 64 KB');
  assert.equal((await ask(raviPhone, 'call:signal', { callId: r.callId, data: { sdp: 'x' } })).ok, false, 'not the device that answered');
  const quiet = noEvent(ashaSocket, 'call:signal');
  const stillOn = noEvent(ashaSocket, 'call:ended');
  const meeraSignal = await ask(meeraSocket, 'call:signal', { callId: r.callId, data: { sdp: 'x' } });
  const meeraEnd = await ask(meeraSocket, 'call:end', { callId: r.callId });
  assert.equal(meeraSignal.ok, false, 'a third person cannot signal');
  assert.equal(meeraEnd.ok, false, 'or end the call');
  assert.match(meeraEnd.error, /ended/);
  await quiet;
  await stillOn;
  assert.equal((await ask(ashaSocket, 'call:end', { callId: 'not-a-call' })).ok, false);
  assert.equal((await ask(ashaSocket, 'call:end', 'nonsense')).ok, false);

  await sleep(1100);
  const endedAsha = nextEvent(ashaSocket, 'call:ended');
  const endedRavi = nextEvent(raviSocket, 'call:ended');
  const logRavi = callLog(raviSocket, direct.id);
  const logAsha = callLog(ashaSocket, direct.id);
  assert.deepEqual(await ask(raviSocket, 'call:end', { callId: r.callId }), { ok: true });
  const ended = await endedAsha;
  assert.equal(ended.reason, 'ended');
  assert.ok(ended.duration >= 1, 'whole seconds from the answer');
  assert.deepEqual(await endedRavi, ended);
  const message = await logRavi;
  assert.equal((await logAsha).id, message.id);
  assert.equal(message.senderId, ashaUser.id, 'the caller sends the log');
  assert.equal(message.envelope, null);
  assert.deepEqual(logBody(message), { type: 'video', status: 'ended', duration: ended.duration });
  assert.equal((await ask(ashaSocket, 'call:end', { callId: r.callId })).ok, false, 'already over');

  for (const [c, other] of [
    [asha, raviUser],
    [ravi, ashaUser],
  ]) {
    const { status, data } = await c.get('/api/calls');
    assert.equal(status, 200);
    assert.equal(data.calls[0].message.id, message.id);
    assert.equal(data.calls[0].message.kind, 'call');
    assert.equal(data.calls[0].conversationId, direct.id);
    assert.equal(data.calls[0].other.id, other.id);
  }
  const history = (await asha.get(`/api/conversations/${direct.id}/messages`)).data.messages;
  assert.deepEqual(logBody(history.at(-1)), { type: 'video', status: 'ended', duration: ended.duration }, 'same shape in the chat history');
  assert.equal((await client().get('/api/calls')).status, 401);
});

test('declined: the caller hears it and the log says declined', async () => {
  const incoming = nextEvent(raviSocket, 'call:incoming');
  const r = await ask(ashaSocket, 'call:start', { conversationId: direct.id, type: 'voice' });
  await incoming;
  assert.equal((await ask(ashaSocket, 'call:reject', { callId: r.callId })).ok, false, 'only the callee declines');
  const ended = nextEvent(ashaSocket, 'call:ended');
  const phone = nextEvent(raviPhone, 'call:ended');
  const log = callLog(ashaSocket, direct.id);
  assert.deepEqual(await ask(raviSocket, 'call:reject', { callId: r.callId }), { ok: true });
  assert.deepEqual(await ended, { callId: r.callId, reason: 'declined', duration: 0 });
  assert.equal((await phone).reason, 'declined', 'the callee’s other devices stop ringing');
  assert.deepEqual(logBody(await log), { type: 'voice', status: 'declined', duration: 0 });
});

test('no answer in time: missed, unread for the callee only', async () => {
  const raviBefore = await unread(ravi, direct.id);
  const ashaBefore = await unread(asha, direct.id);
  const ended = nextEvent(ashaSocket, 'call:ended');
  const ravisEnded = nextEvent(raviSocket, 'call:ended');
  const log = callLog(raviSocket, direct.id);
  const r = await ask(ashaSocket, 'call:start', { conversationId: direct.id, type: 'video' });
  assert.equal(r.ok, true);
  assert.deepEqual(await ended, { callId: r.callId, reason: 'missed', duration: 0 });
  assert.equal((await ravisEnded).reason, 'missed');
  assert.deepEqual(logBody(await log), { type: 'video', status: 'missed', duration: 0 });
  assert.equal(await unread(ravi, direct.id), raviBefore + 1, 'a missed call is unread for the callee');
  assert.equal(await unread(asha, direct.id), ashaBefore, 'and not for the caller');
  assert.equal(ashaBefore, 0);
  const preview = (await ravi.get('/api/conversations')).data.conversations.find((c) => c.id === direct.id);
  assert.equal(preview.lastMessage.kind, 'call');
});

test('the caller hangs up while it rings: cancelled, logged as missed', async () => {
  const ringing = nextEvent(ashaSocket, 'call:ringing');
  const r = await ask(ashaSocket, 'call:start', { conversationId: direct.id, type: 'voice' });
  await ringing;
  const ended = nextEvent(raviSocket, 'call:ended');
  const phone = nextEvent(raviPhone, 'call:ended');
  const mine = nextEvent(ashaSocket, 'call:ended');
  const log = callLog(raviSocket, direct.id);
  assert.deepEqual(await ask(ashaSocket, 'call:end', { callId: r.callId }), { ok: true });
  assert.deepEqual(await ended, { callId: r.callId, reason: 'cancelled', duration: 0 });
  assert.equal((await phone).reason, 'cancelled');
  assert.equal((await mine).reason, 'cancelled');
  assert.deepEqual(logBody(await log), { type: 'voice', status: 'missed', duration: 0 });
});

test('one call per person: a second caller hears busy, and so does a second call of the caller', async () => {
  const callId = await answeredCall();
  const busyLog = callLog(meeraSocket, meeraRavi.id);
  const noRing = noEvent(raviSocket, 'call:incoming');
  const r = await ask(meeraSocket, 'call:start', { conversationId: meeraRavi.id, type: 'voice' });
  assert.equal(r.ok, false);
  assert.equal(r.busy, true);
  assert.equal(r.error, 'Ravi Call is on another call.');
  await noRing;
  const message = await busyLog;
  assert.equal(message.senderId, meeraUser.id);
  assert.deepEqual(logBody(message), { type: 'voice', status: 'busy', duration: 0 });

  const again = await ask(ashaSocket, 'call:start', { conversationId: ashaZed.id, type: 'voice' });
  assert.deepEqual(again, { ok: false, error: 'You are already on a call.' });
  assert.equal((await ask(zedSocket, 'call:start', { conversationId: ashaZed.id, type: 'voice' })).busy, true, 'Asha is busy for Zed too');

  const ended = nextEvent(raviSocket, 'call:ended');
  await ask(ashaSocket, 'call:end', { callId });
  assert.equal((await ended).reason, 'ended');
});

test('who may call: direct chats only, members only, nobody blocked, valid requests only', async () => {
  let r = await ask(ashaSocket, 'call:start', { conversationId: group.id, type: 'voice' });
  assert.deepEqual(r, { ok: false, error: 'Calls are only possible in one-to-one chats.' });
  r = await ask(meeraSocket, 'call:start', { conversationId: direct.id, type: 'voice' });
  assert.deepEqual(r, { ok: false, error: 'Chat not found.' }, 'not a member');
  assert.equal((await ask(ashaSocket, 'call:start', { conversationId: 'nope', type: 'voice' })).ok, false);
  assert.equal((await ask(ashaSocket, 'call:start', { conversationId: direct.id, type: 'fax' })).ok, false);
  assert.equal((await ask(ashaSocket, 'call:start', null)).ok, false);

  assert.equal((await zed.put(`/api/users/${ashaUser.id}/block`)).status, 200);
  const noRing = noEvent(zedSocket, 'call:incoming');
  r = await ask(ashaSocket, 'call:start', { conversationId: ashaZed.id, type: 'video' });
  assert.deepEqual(r, { ok: false, error: "You can't call this person." }, 'blocked by them');
  r = await ask(zedSocket, 'call:start', { conversationId: ashaZed.id, type: 'video' });
  assert.equal(r.ok, false, 'blocked by me');
  await noRing;
  await zed.del(`/api/users/${ashaUser.id}/block`);

  // Nobody is left marked busy by a refused call.
  const callId = await answeredCall();
  await ask(ashaSocket, 'call:end', { callId });
});

test('the callee’s device drops during a call: the caller hears disconnected', async () => {
  const callId = await answeredCall('video');
  const ended = nextEvent(ashaSocket, 'call:ended');
  const log = callLog(ashaSocket, direct.id);
  raviSocket.disconnect();
  const e = await ended;
  assert.equal(e.callId, callId);
  assert.equal(e.reason, 'disconnected');
  assert.equal(logBody(await log).status, 'ended', 'it was answered, so it is an ended call');
  // Both are free again.
  raviSocket = await connect(ravi);
  const again = await answeredCall();
  await ask(raviSocket, 'call:end', { callId: again });
});

test('ICE servers: the public STUN server by default, CALL_ICE_SERVERS when it is usable', async () => {
  const fallback = [{ urls: 'stun:stun.l.google.com:19302' }];
  const r = await asha.get('/api/calls/ice');
  assert.deepEqual(r.data, { iceServers: fallback });
  assert.equal(r.headers.get('permissions-policy'), 'camera=(self), microphone=(self), display-capture=(self), geolocation=()', 'the browser may use camera, mic and screen here');
  assert.equal((await client().get('/api/calls/ice')).status, 401);
  assert.deepEqual(iceServers(''), fallback);
  assert.deepEqual(iceServers('not json'), fallback);
  assert.deepEqual(iceServers('{"urls":"stun:x"}'), fallback, 'must be a list');
  assert.deepEqual(iceServers('[{"nope":1}]'), fallback);
  const turn = [
    { urls: ['turn:turn.example.test:3478?transport=udp', 'turns:turn.example.test:443'], username: 'u', credential: 'p' },
    { urls: 'stun:stun.example.test' },
  ];
  assert.deepEqual(iceServers(JSON.stringify([...turn, { urls: 5 }])), turn);
});
