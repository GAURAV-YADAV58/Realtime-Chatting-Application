-- Voice and video calls: the media goes browser to browser, so the only thing stored is the call log,
-- one 'call' message per call with a plain JSON body {type, status, duration} (metadata, like system lines).
alter table messages drop constraint messages_kind_check;
alter table messages
  add constraint messages_kind_check check (kind in ('text', 'file', 'sticker', 'gif', 'system', 'call'));

-- The Calls list reads only call-log messages, newest first.
create index messages_call_idx on messages (id desc) where kind = 'call';
