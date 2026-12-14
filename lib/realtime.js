// The Socket.IO server and the presence map are created by server.js and shared with the
// route handlers through globalThis (same process, separately bundled modules).

export function emitToUsers(userIds, event, data) {
  const io = globalThis.__chatIo;
  if (!io || !userIds.length) return;
  io.to([...new Set(userIds)].map((id) => `user:${id}`)).emit(event, data);
}

// Signing out (only: that session) or changing the password (except: the current session) must also cut the live
// connections, because a socket is authenticated once, when it connects.
export async function disconnectSessions(userId, { only = null, except = null } = {}) {
  const io = globalThis.__chatIo;
  if (!io) return;
  for (const s of await io.in(`user:${userId}`).fetchSockets()) {
    if ((only && s.data.sessionId === only) || (!only && s.data.sessionId !== except)) s.disconnect(true);
  }
}

export function isOnline(userId) {
  return (globalThis.__chatPresence?.get(userId) || 0) > 0;
}

// Profile changes and presence go to every connected person: anyone may have this user in a list.
export function emitAll(event, data) {
  globalThis.__chatIo?.emit(event, data);
}
