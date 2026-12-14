# Realtime Chat

An end-to-end encrypted messenger for the web: Next.js 16 + React 19, Node.js, Socket.IO and PostgreSQL.
It started from the "Realtime Chatting Application" mini-project report (PHP/MySQL/AJAX) and grew into an app with
the everyday features of WhatsApp, Telegram and Instagram. See `docs/ANALYSIS.md` for the full analysis.

**Continuing this project with an AI assistant?** Start with `docs/handover/00_START_HERE.md` and
`docs/handover/AI_MEMORY.md`.

## Requirements

- Node.js 20.12 or newer (developed on Node 24) and npm.
- Nothing else for local development: no PostgreSQL install, no Docker.
- A modern browser (Chrome, Edge, Firefox, Safari). Encryption, voice notes and calls need `localhost` or HTTPS.

## Run it

```powershell
npm ci
npm run dev
```

Open http://localhost:3100. With no `DATABASE_URL`, the server starts a local PostgreSQL (PGlite) and keeps its data
in `.pgdata`. Create two accounts (two browsers, or one normal and one private window) to chat between them.

Production:

```powershell
npm run build
npm start
```

Set `DATABASE_URL` (any PostgreSQL 13+; add `PGSSL=require` for hosted ones). Migrations run on start.
Because Socket.IO needs a long-running server, deploy to a Node host (a VPS, Render, Railway, Fly.io); Vercel's
serverless functions cannot keep WebSockets open. Put it behind HTTPS.

Configuration lives in `.env` (copy `.env.example`; every variable is explained in
`docs/handover/10_INTEGRATIONS_AND_ENV.md`). Deployment details (Docker, nginx, SSL, backups): `docs/handover/14_DEPLOYMENT.md`.

Optional: `GIPHY_API_KEY` (free from developers.giphy.com) turns on GIF and GIF-sticker search. Without it the built-in
sticker pack and your own uploaded GIFs and stickers still work.

## Tests

```powershell
npm test
```

Builds the production app, starts it against an empty in-memory PostgreSQL, and runs 19 end-to-end tests of the API
and realtime events, 9 call-signalling tests, 8 regression tests for fixed bugs and 12 unit tests of the encryption (48 in all).

## Features

- **Messaging:** live delivery, typing, online / last seen, sent / delivered / read ticks, replies, edits (24 h),
  emoji reactions, forward (up to 5 chats), delete for me / for everyone, pinned message, message info,
  in-chat search with jump to the result, drafts, unread divider, jump-to-latest button.
- **Media:** photos, videos, documents and voice messages (all encrypted), GIFs and GIPHY stickers, a built-in sticker pack,
  your own stickers, emoji picker, full-screen viewer, drag-and-drop and paste.
- **Chats:** pin (3), mute, archive, **lock with a secret code**, **hide locked chats** (type the code in search),
  clear chat, block, All / Unread / Groups filters, shared Media / Files / Links.
- **Groups:** admins, make / dismiss admin, only admins can send, only admins can edit info, invite links, photo and description.
- **Status:** 24-hour text and photo stories with a story-ring row, viewer and "seen by".
- **Look:** System / Light / Dark / **Night reading** themes, 6 accent colours, 5 chat wallpapers, 3 text sizes, phone layout
  down to 320 px, installable as an app (PWA).
- **Privacy:** hide online status and last seen, turn read receipts off, desktop notifications that hide locked chats' content.
- **Calls:** 1:1 voice and video calls (WebRTC, browser to browser), mute, camera, switch camera, screen share,
  picture-in-picture, minimise to a bar, call log with "Call back", Calls view. Set `CALL_ICE_SERVERS` for a TURN server
  on strict networks.

## End-to-end encryption

- Each account has an ECDH P-256 key pair made in the browser. The private key is stored on the server only encrypted with a key
  derived from your password (PBKDF2, 310,000 rounds), and the password itself never leaves the browser (the server receives a
  separate derived secret and hashes it again with scrypt). On this device the key is kept in IndexedDB and cannot be exported.
- Every message, caption, file, voice note, GIF and sticker choice is encrypted with a fresh AES-256-GCM key, wrapped for each member
  of the chat (HKDF over ECDH + AES-KW). The server stores and relays only ciphertext and refuses a message that is not wrapped for
  exactly the current members. Contact info shows a 60-digit security code to compare in person.
- Not encrypted: reactions, Status, names and photos, group names, and system lines ("X joined").
- A forgotten password cannot be reset without losing message history: that is the price of the server not holding your key.

## Layout

```
server.js        Next.js + Socket.IO on one port (+ local PostgreSQL when no DATABASE_URL)
migrations/      SQL schema
lib/             server logic: auth, chat, e2ee checks, images, status, gifs, chat lock
app/api/**       REST API          app/(login, register, chat, join)   pages
components/      React UI, crypto.js (WebCrypto), keystore.js (IndexedDB), prefs.js (themes)
styles/, app/globals.css           design system
tests/           end-to-end and encryption tests
docs/            ANALYSIS.md, CONTRACT.md, CALLS.md, HANDOFF-*.md, handover/ (full documentation set)
```

## Troubleshooting

| Problem | Fix |
|---|---|
| `npm run dev` waits a long time on first start | PGlite creates `.pgdata` and Next.js compiles pages on first visit; wait for "Realtime Chat ready". |
| Port 3100 already in use | Set `PORT=3200` in `.env`, or stop the other process. |
| "Another next dev server is already running" | Only one dev server per folder; stop the other one. `npm test` uses a production build and can run alongside. |
| Start fails with a migration error | Check `DATABASE_URL`; the user needs rights to create tables. Locally you can delete `.pgdata` to start over (deletes all local data). |
| Hosted PostgreSQL refuses the connection (SSL) | Add `PGSSL=require`. |
| "Unlock your messages" after opening a new browser | Normal: this device has no key yet. Enter your password; the key is unwrapped in the browser. |
| "The people in this chat changed" when sending | A member joined or left while you typed; send again (the app re-encrypts for the new member list). |
| GIF tab says GIF search needs a key | Add `GIPHY_API_KEY` to `.env` and restart. |
| Camera or microphone does not work | Use `localhost` or HTTPS, allow the browser permission, and check another app is not using the device. Embedded previews may block devices. |
| Calls connect on the same network but not across networks | Add a TURN server in `CALL_ICE_SERVERS`. |
| Signed in on the server but the page shows the sign-in screen | The session expired (30 days) or the password was changed on another device; sign in again. |

## FAQ

**Can the server read my messages?** No. It stores ciphertext and keys wrapped with a key derived from your password.
It can see metadata (who, when, sizes), reactions, Status, names and photos.

**I forgot my password. Can it be reset?** Not without losing message history: only your password can unwrap your key.
There is no reset flow yet.

**Can I deploy it on Vercel?** No. Use a Node host that keeps a process running (VPS, Render, Railway, Fly.io), with HTTPS.

**Do I need PostgreSQL installed to develop?** No. Without `DATABASE_URL` the app runs PGlite (PostgreSQL in
WebAssembly) and keeps data in `.pgdata`.

**Are group calls supported?** Not yet; calls are 1:1. Group calls need a media server (SFU).

**Can I add an AI assistant?** It is designed but not built. See `docs/handover/17_BACKLOG.md`.

## Not built yet

Group calls, push notifications when the browser is closed (Web Push), link previews, password reset and email
verification, account deletion, multi-server scaling (Socket.IO Redis adapter), AI assistant.
