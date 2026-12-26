-- front와 back의 로그. Supabase 대시보드의 SQL Editor에서 한 번 실행한다.
-- 누구나 넣을 수만 있고(publishable key) 읽을 수는 없다. 읽기는 대시보드에서 한다.

create table if not exists public.punch_logs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  at timestamptz not null,
  source text not null check (source in ('front', 'back')),
  client_id text check (char_length(client_id) <= 64),
  sid text check (char_length(sid) <= 64),
  message text not null check (char_length(message) <= 2000)
);

create index if not exists punch_logs_client_at on public.punch_logs (client_id, at);

alter table public.punch_logs enable row level security;
revoke all on table public.punch_logs from anon, authenticated;
grant insert on table public.punch_logs to anon, authenticated;

drop policy if exists punch_logs_insert on public.punch_logs;
create policy punch_logs_insert on public.punch_logs for insert to anon, authenticated with check (true);

-- 읽기 예: client 하나의 양쪽 로그 (at은 각자의 시계라 조금 어긋날 수 있다)
-- select at, source, message from public.punch_logs where client_id = '여기에 id' order by at, id;
