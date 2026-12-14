-- Features from everyday messaging apps (WhatsApp, Telegram, Instagram) and end-to-end encryption.

-- Profile photos, group photos, status pictures and stickers. Readable by any signed-in user.
create table images (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid references users(id) on delete cascade,
  mime_type  text not null,
  data       bytea not null,
  created_at timestamptz not null default now()
);

alter table users
  add column avatar_id             uuid references images(id) on delete set null,
  -- End-to-end encryption: the public key, and the private key encrypted in the browser with a key
  -- derived from the password. The server can read neither the password nor the private key.
  add column public_key            text,
  add column encrypted_private_key text,
  add column key_salt              text,
  add column key_iv                text,
  -- Chat lock: the secret code that opens locked chats (hashed), and whether the folder is hidden.
  add column chat_lock_hash        text,
  add column hide_locked           boolean not null default false,
  -- Privacy.
  add column hide_presence         boolean not null default false,
  add column read_receipts         boolean not null default true;

alter table conversations
  add column description       text not null default '',
  add column avatar_id         uuid references images(id) on delete set null,
  add column pinned_message_id bigint references messages(id) on delete set null,
  add column only_admins_send  boolean not null default false,
  add column only_admins_edit  boolean not null default false,
  add column invite_code       text unique;

-- Per person, per chat: what reached their device, and how they keep the chat.
alter table conversation_members
  add column last_delivered_message_id bigint not null default 0,
  add column pinned_at          timestamptz,
  add column muted              boolean not null default false,
  add column archived           boolean not null default false,
  add column locked             boolean not null default false,
  add column cleared_message_id bigint not null default 0;

-- A user message's body is now an encrypted envelope (JSON); system messages stay plain text.
alter table messages drop constraint messages_kind_check;
alter table messages
  add constraint messages_kind_check check (kind in ('text', 'file', 'sticker', 'gif', 'system')),
  add column reply_to_id bigint references messages(id) on delete set null,
  add column edited_at   timestamptz,
  add column forwarded   boolean not null default false;

-- One reaction per person per message; choosing another replaces it.
create table message_reactions (
  message_id bigint not null references messages(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

-- "Delete for me".
create table message_hidden (
  message_id bigint not null references messages(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  primary key (message_id, user_id)
);

create table user_blocks (
  blocker_id uuid not null references users(id) on delete cascade,
  blocked_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

-- Your own sticker collection (uploaded, or saved from a sticker someone sent).
create table user_stickers (
  user_id    uuid not null references users(id) on delete cascade,
  image_id   uuid not null references images(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, image_id)
);

-- Status (stories): a text on a colour, or a photo with a caption, gone after 24 hours.
create table statuses (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null check (kind in ('text', 'image')),
  body       text,
  background text,
  image_id   uuid references images(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours'
);
create index statuses_user_idx on statuses (user_id, expires_at);

create table status_views (
  status_id uuid not null references statuses(id) on delete cascade,
  viewer_id uuid not null references users(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (status_id, viewer_id)
);
