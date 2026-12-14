// One process, one port: Next.js serves the pages and the REST API, and Socket.IO carries
// the realtime events (new messages, typing, read receipts, online status).
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const prod = process.argv.includes('--prod');
process.env.NODE_ENV = prod ? 'production' : 'development';

const port = Number(process.env.PORT || 3100);
const hostname = process.env.HOST || '0.0.0.0';

let localDb = null;
if (!process.env.DATABASE_URL) {
  const { startLocalPostgres } = await import('./lib/local-db.js');
  localDb = await startLocalPostgres();
  process.env.DATABASE_URL = localDb.url;
  process.env.PG_POOL_MAX = '1';
  console.log(`> No DATABASE_URL set: using local PGlite PostgreSQL in ${process.env.PGLITE_DIR || '.pgdata'}`);
}

const { migrate } = await import('./lib/migrate.js');
const applied = await migrate();
if (applied.length) console.log(`> Applied migrations: ${applied.join(', ')}`);

const { default: next } = await import('next');
const { Server } = await import('socket.io');
const { userFromToken, readCookie, SESSION_COOKIE, sessionIdOf } = await import('./lib/auth.js');
const { q } = await import('./lib/db.js');
const { UUID_RE } = await import('./lib/validate.js');
const { markDelivered } = await import('./lib/chat.js');
const { deleteExpiredStatuses } = await import('./lib/status.js');
const { attachCalls } = await import('./lib/calls.js');

const app = next({ dev: !prod, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();

// Route handlers read the client's address from x-client-ip, set only here: a value a client sends under that name is
// overwritten. Behind your own reverse proxy (TRUST_PROXY=1) the last X-Forwarded-For entry, added by that proxy, is used.
const httpServer = createServer((req, res) => {
  const forwarded = process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  req.headers['x-client-ip'] = forwarded || req.socket.remoteAddress || 'unknown';
  handle(req, res);
});

const io = new Server(httpServer, {
  // Leave other WebSocket upgrades (Next.js hot reload) alone.
  destroyUpgrade: false,
  // A browser page from another site may not open a socket with this site's cookie.
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    try {
      callback(null, new URL(origin).host === (req.headers['x-forwarded-host'] || req.headers.host));
    } catch {
      callback(null, false);
    }
  },
});
const presence = new Map(); // userId -> number of open sockets
globalThis.__chatIo = io;
globalThis.__chatPresence = presence;

io.use(async (socket, nextFn) => {
  try {
    const token = readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
    const user = await userFromToken(token);
    if (!user) return nextFn(new Error('unauthorized'));
    socket.data.userId = user.id;
    socket.data.sessionId = sessionIdOf(token);
    socket.data.hidePresence = user.hide_presence;
    nextFn();
  } catch (err) {
    nextFn(err);
  }
});

io.on('connection', (socket) => {
  const userId = socket.data.userId;
  socket.join(`user:${userId}`);
  const count = (presence.get(userId) || 0) + 1;
  presence.set(userId, count);
  // Someone who hides their online status is never announced (the privacy route speaks for them).
  if (count === 1 && !socket.data.hidePresence) io.emit('presence', { userId, online: true });

  // Voice and video calls: ringing, setup relay and the call log (lib/calls.js; it also ends a call when this socket drops).
  attachCalls(io, socket);

  // Typing is not stored: it is passed to the chat's other members only.
  socket.on('typing', async (payload) => {
    const conversationId = payload?.conversationId;
    if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) return;
    try {
      const { rows } = await q('select user_id from conversation_members where conversation_id = $1', [conversationId]);
      const ids = rows.map((r) => r.user_id);
      if (!ids.includes(userId)) return;
      const rooms = ids.filter((id) => id !== userId).map((id) => `user:${id}`);
      if (rooms.length) io.to(rooms).emit('typing', { conversationId, userId, typing: !!payload.typing });
    } catch (err) {
      console.error('typing', err);
    }
  });

  // A message reached this device: the sender's second (grey) tick.
  socket.on('delivered', async (payload) => {
    const conversationId = payload?.conversationId;
    const messageId = Number(payload?.messageId);
    if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId) || !Number.isSafeInteger(messageId) || messageId <= 0) return;
    try {
      await markDelivered(conversationId, userId, messageId);
    } catch (err) {
      console.error('delivered', err);
    }
  });

  socket.on('disconnect', async () => {
    const left = (presence.get(userId) || 1) - 1;
    if (left > 0) return presence.set(userId, left);
    presence.delete(userId);
    try {
      // Last seen is always kept (it shows again if the person stops hiding), but only announced when not hidden.
      const { rows } = await q('update users set last_seen_at = now() where id = $1 returning last_seen_at, hide_presence', [userId]);
      if (rows[0] && !rows[0].hide_presence) io.emit('presence', { userId, online: false, lastSeenAt: rows[0].last_seen_at });
    } catch (err) {
      console.error('presence', err);
    }
  });
});

// Statuses last 24 hours: once an hour the expired ones and their pictures are deleted for good.
const cleanStatuses = () => deleteExpiredStatuses().catch((err) => console.error('status cleanup', err));
cleanStatuses();
const cleanup = setInterval(cleanStatuses, 60 * 60 * 1000);
cleanup.unref();

httpServer.listen(port, hostname, () => {
  console.log(`> Realtime Chat ready on http://localhost:${port} (${prod ? 'production' : 'development'})`);
});

async function shutdown() {
  clearInterval(cleanup);
  io.close();
  httpServer.close();
  await globalThis.__chatPool?.end().catch(() => {});
  await localDb?.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
