-- ASTER multi-device sync (server/sync/supabase-sync.ts).
--
-- Every row belongs to one Supabase Auth user. Row-Level Security limits each
-- signed-in user to their own rows; the app only ever holds the publishable
-- (anon) key plus the user's own access token, never the secret key.
--
-- Primary keys lead with user_id, so two people can never collide on an id
-- (and an upsert can never reveal or touch another person's row).
--
-- `version` comes from one server-side sequence, set by a trigger on every
-- insert and update: clients pull `version > cursor` in order and cannot
-- forge it. Rows are never hard-deleted by clients (no DELETE grant);
-- deletions are tombstones (deleted_at).

create sequence if not exists public.aster_sync_version as bigint;

create or replace function public.aster_sync_stamp() returns trigger
language plpgsql
-- definer: clients have no rights on the sequence, so they cannot pick versions
security definer
set search_path = ''
as $$
begin
  new.version := nextval('public.aster_sync_version');
  new.updated_at := now();
  return new;
end;
$$;

-- ── profile ───────────────────────────────────────────────────────────────
create table if not exists public.aster_profiles (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  display_name text,
  updated_at timestamptz not null default now(),
  version bigint not null default 0
);

-- ── bots ──────────────────────────────────────────────────────────────────
create table if not exists public.aster_bots (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  soul text,
  model_selection jsonb,
  approval_mode text,
  -- the bot's portable settings (an allow-list chosen by the app: never
  -- paths, credentials, permissions or engine sessions)
  record jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0,
  primary key (user_id, id)
);

-- ── threads (a bot's conversations) ────────────────────────────────────────
create table if not exists public.aster_threads (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  bot_id text not null,
  title text,
  archived_at timestamptz,
  aster_mode text,
  growth_stage text,
  record jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0,
  primary key (user_id, id)
);

-- ── messages (idempotent on (user_id, thread_id, id)) ──────────────────────
create table if not exists public.aster_messages (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  thread_id text not null,
  id text not null,
  at bigint not null,
  role text not null,
  kind text not null,
  text text,
  body_json jsonb not null,
  send_id text,
  updated_at timestamptz not null default now(),
  version bigint not null default 0,
  primary key (user_id, thread_id, id)
);
create unique index if not exists aster_messages_send_id
  on public.aster_messages (user_id, thread_id, send_id) where send_id is not null;

-- ── long-term memory files (MEMORY.md, memory/*.md) ────────────────────────
create table if not exists public.aster_memories (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  bot_id text not null,
  path text not null check (path = 'MEMORY.md' or (path like 'memory/%.md' and position('..' in path) = 0)),
  text text not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0,
  primary key (user_id, bot_id, path)
);

-- ── version stamps, pull indexes, RLS ─────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['aster_profiles', 'aster_bots', 'aster_threads', 'aster_messages', 'aster_memories'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_stamp', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.aster_sync_stamp()', t || '_stamp', t);
    execute format('create index if not exists %I on public.%I (user_id, version)', t || '_pull', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t || '_select_own', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t || '_insert_own', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t || '_update_own', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end;
$$;

revoke all on sequence public.aster_sync_version from anon, authenticated;
revoke all on function public.aster_sync_stamp() from public, anon, authenticated;
