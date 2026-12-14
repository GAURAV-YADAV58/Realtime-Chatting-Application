'use client';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { decryptFile, decryptMessage, safetyNumber as computeSafetyNumber } from './crypto.js';
import { durationLabel, firstName, isImage, isVideo } from './format';
import { callPreview } from './calls/summary'; // calls

export const AppContext = createContext(null);
export const CryptoContext = createContext(null);

// { me, setMe, socket, people, conversations, showError(err), showToast(text) }
export const useApp = () => useContext(AppContext);
// { plain(msgLike), fileUrl(message), preview(message, conv), safetyNumber(user), decrypt(msgLike) → Promise<{payload,key}>,
//   version (a counter that moves whenever a decryption finished, for dependency lists) }
export const useCrypto = () => useContext(CryptoContext);

// One line describing a decrypted payload: the text, or what kind of thing it is.
export function describePayload(payload, kind) {
  if (kind === 'sticker' || payload.gif?.sticker) return 'Sticker';
  if (kind === 'gif') return 'GIF';
  const f = payload.file;
  if (!f) return payload.text || '';
  const what = f.voice
    ? `Voice message (${durationLabel(f.duration)})`
    : isImage(f.mimeType)
      ? 'Photo'
      : isVideo(f.mimeType)
        ? 'Video'
        : f.name;
  return [what, payload.text].filter(Boolean).join(' · ');
}

// The decryption engine behind useCrypto(). ChatApp calls this hook and provides its value, so the app
// itself (notifications, search, forward, edit) shares one cache with every component. The functions stay
// the same across renders; the object changes whenever a decryption finished, which re-renders consumers.
export function useCryptoEngine({ me, privateKey, conversations, people }) {
  const [version, setVersion] = useState(0);
  const live = useRef(null);
  live.current = { me, conversations, people };
  const [engine] = useState(() => createEngine(live, privateKey, () => setVersion((v) => v + 1)));
  useEffect(() => engine.dispose, [engine]);
  return useMemo(() => ({ ...engine.api, version }), [engine, version]);
}

function createEngine(live, privateKey, changed) {
  const cache = new Map(); // `${id}:${envelope iv}` -> { promise, result }
  const files = new Map(); // attachment id -> Promise<{ url, mimeType, name }>

  // A reply quote has no conversationId: then any chat's members, then the people list, are searched.
  function senderKey(senderId, conversationId) {
    const { me, conversations, people } = live.current;
    if (senderId === me.id) return me.publicKey;
    const scoped = conversationId ? conversations.filter((c) => c.id === conversationId) : [];
    for (const c of [...scoped, ...conversations]) {
      const m = c.members.find((x) => x.id === senderId);
      if (m?.publicKey) return m.publicKey;
    }
    return people.find((p) => p.id === senderId)?.publicKey || null;
  }

  // The envelope's iv is new for every encryption, so an edited message gets a fresh cache entry.
  const cacheId = (m) => `${m.id}:${m.envelope.iv}`;

  function decrypt(m, conversationId = m?.conversationId) {
    if (!m?.envelope) return Promise.reject(new Error('Nothing to decrypt.'));
    const hit = cache.get(cacheId(m));
    if (hit) return hit.promise;
    const senderPublicKey = senderKey(m.senderId, conversationId);
    const promise = decryptMessage({ envelope: m.envelope, myId: live.current.me.id, privateKey, senderPublicKey });
    // An unknown sender key may still arrive (people list loading): that failure is not remembered.
    if (!senderPublicKey) return promise;
    const entry = { promise, result: null };
    cache.set(cacheId(m), entry);
    promise
      .then(
        ({ payload }) => (entry.result = { status: 'ok', payload }),
        () => (entry.result = { status: 'error' }),
      )
      .then(changed);
    return promise;
  }

  // Never throws: a render asks, and is re-rendered once the answer is known.
  function plain(m) {
    if (!m) return { status: 'error' };
    if (m.pending) return { status: 'ok', payload: m.payload };
    if (!m.envelope) return { status: 'error' };
    const hit = cache.get(cacheId(m));
    if (hit) return hit.result || { status: 'pending' };
    decrypt(m).catch(() => {});
    return cache.has(cacheId(m)) ? { status: 'pending' } : { status: 'error' };
  }

  function fileUrl(m) {
    if (m.pending && m.localUrl) {
      return Promise.resolve({ url: m.localUrl, mimeType: m.payload.file.mimeType, name: m.payload.file.name });
    }
    if (!m.attachment) return Promise.reject(new Error('This message has no file.'));
    const id = m.attachment.id;
    if (!files.has(id)) {
      const p = (async () => {
        const { payload, key } = await decrypt(m);
        const res = await fetch(`/api/attachments/${id}`);
        if (!res.ok) throw new Error('The file could not be downloaded.');
        const bytes = await decryptFile(key, payload.file.iv, await res.arrayBuffer());
        const mimeType = payload.file.mimeType || 'application/octet-stream';
        return { url: URL.createObjectURL(new Blob([bytes], { type: mimeType })), mimeType, name: payload.file.name };
      })();
      // A failed download may work next time.
      p.catch(() => files.delete(id));
      files.set(id, p);
    }
    return files.get(id);
  }

  function preview(m, conv) {
    if (!m) return conv?.type === 'group' ? 'Group created' : 'No messages yet';
    if (m.kind === 'system') return m.body || '';
    if (m.deletedAt) return 'This message was deleted';
    if (m.kind === 'call') return callPreview(m, live.current.me.id); // calls: "Missed voice call", "You: Video call · 2:31"
    const p = plain(m);
    const text = p.status === 'ok' ? describePayload(p.payload, m.kind) : 'Encrypted message';
    const { me, people } = live.current;
    if (m.senderId === me.id) return `You: ${text}`;
    if (conv?.type === 'group') {
      const sender = conv.members.find((x) => x.id === m.senderId) || people.find((x) => x.id === m.senderId);
      return `${firstName(sender)}: ${text}`;
    }
    return text;
  }

  function safetyNumber(user) {
    const mine = live.current.me.publicKey;
    if (!mine || !user?.publicKey) return Promise.reject(new Error('This person has not set up encryption yet.'));
    return computeSafetyNumber(mine, user.publicKey);
  }

  const dispose = () => files.forEach((p) => p.then(({ url }) => URL.revokeObjectURL(url), () => {}));

  return { api: { plain, fileUrl, preview, safetyNumber, decrypt }, dispose };
}
