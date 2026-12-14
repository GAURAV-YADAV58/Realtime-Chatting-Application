-- Realtime Chat: first schema.
-- The PDF's design had users, messages and an optional sessions table; groups and file sharing
-- (its "future improvements") add conversations, members and attachments.

create table users (
  id            uuid primary key default gen_random_uuid(),
  first_name    text not null,
  last_name     text not null,
  email         text not null,
  password_hash text not null,
  about         text not null default '',
  avatar_color  text not null,
  last_seen_at  timestamptz,
  created_at    timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

-- The cookie holds a random token; only its SHA-256 is stored, so a leaked table cannot sign anyone in.
create table sessions (
  id          text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  user_agent  text not null default '',
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_user_idx on sessions (user_id);

create table conversations (
  id              uuid primary key default gen_random_uuid(),
  type            text not null check (type in ('direct', 'group')),
  title           text,
  -- "smallerId:largerId" for a direct chat, so two people never get two chats.
  direct_key      text unique,
  created_by      uuid references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz,
  check ((type = 'direct') = (direct_key is not null)),
  check (type = 'direct' or title is not null)
);

create table conversation_members (
  conversation_id      uuid not null references conversations(id) on delete cascade,
  user_id              uuid not null references users(id) on delete cascade,
  role                 text not null default 'member' check (role in ('admin', 'member')),
  last_read_message_id bigint not null default 0,
  joined_at            timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index conversation_members_user_idx on conversation_members (user_id);

create table attachments (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  uploader_id     uuid references users(id) on delete set null,
  file_name       text not null,
  mime_type       text not null,
  size_bytes      integer not null,
  data            bytea not null,
  created_at      timestamptz not null default now()
);

create table messages (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  sender_id       uuid references users(id) on delete set null,
  kind            text not null check (kind in ('text', 'file', 'system')),
  body            text,
  attachment_id   uuid references attachments(id) on delete set null,
  created_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index messages_conversation_idx on messages (conversation_id, id desc);
