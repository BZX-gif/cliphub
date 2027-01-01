-- ClipBridge core schema (applied first; superseded by 0002 which moves these
-- objects into the PostgREST-exposed `public` schema with a `cliphub_` prefix).
-- Zero-cost design: Postgres is the single source of truth for the storage ceiling
-- (900 MiB of the provider's free 1 GB; see 0003_raise_capacity.sql).

create schema if not exists cliphub;

-- ---------------------------------------------------------------------------
-- Capacity ledger: exactly one row. Every mutation takes a row lock so that
-- concurrent reservations can never oversubscribe the application cap.
-- ---------------------------------------------------------------------------
create table if not exists cliphub.capacity (
  id           boolean primary key default true check (id),
  max_bytes    bigint  not null,
  reserved_bytes bigint not null default 0 check (reserved_bytes >= 0),
  stored_bytes bigint not null default 0 check (stored_bytes >= 0),
  updated_at   timestamptz not null default now(),
  constraint capacity_ceiling check (max_bytes > 0 and reserved_bytes + stored_bytes <= max_bytes)
);

insert into cliphub.capacity (id, max_bytes)
values (true, 943718400) -- 900 MiB, application ceiling (NOT the provider allowance)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Transfers
-- ---------------------------------------------------------------------------
create table if not exists cliphub.transfers (
  id                 uuid primary key default gen_random_uuid(),
  -- public, high-entropy identifier used in the share URL (never sequential)
  public_id          text not null unique,
  -- sha256 of the uploader's bearer token; the raw token is shown only once
  upload_secret_hash text not null,
  password_hash      text not null,
  status             text not null default 'uploading'
                     check (status in ('uploading','ready','purging','deleted','expired','failed')),
  chunk_size         integer not null check (chunk_size between 1048576 and 41943040),
  file_count         integer not null check (file_count between 1 and 20),
  declared_bytes     bigint  not null check (declared_bytes > 0),
  reserved_bytes     bigint  not null default 0,
  stored_bytes       bigint  not null default 0,
  created_at         timestamptz not null default now(),
  upload_deadline    timestamptz not null,
  expires_at         timestamptz not null,
  completed_at       timestamptz,
  last_unlocked_at   timestamptz,
  recipient_confirmed_at timestamptz,
  deleted_at         timestamptz,
  delete_reason      text,
  failed_attempts    integer not null default 0,
  purge_attempts     integer not null default 0,
  client_fingerprint text,
  constraint transfer_window check (expires_at > created_at)
);

create index if not exists transfers_status_idx on cliphub.transfers (status, expires_at);
create index if not exists transfers_upload_deadline_idx on cliphub.transfers (status, upload_deadline);

create table if not exists cliphub.files (
  id          uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references cliphub.transfers (id) on delete cascade,
  position    integer not null check (position >= 0),
  name        text not null,
  mime        text not null,
  size_bytes  bigint not null check (size_bytes > 0),
  chunk_count integer not null check (chunk_count > 0),
  -- sha-256 of the whole original file, computed in the browser (optional but
  -- always recorded at finalize when the browser can provide it)
  sha256      text,
  status      text not null default 'pending'
              check (status in ('pending','uploaded','verified','deleted')),
  verified_at timestamptz,
  deleted_at  timestamptz,
  unique (transfer_id, position)
);

create table if not exists cliphub.chunks (
  id          bigserial primary key,
  file_id     uuid not null references cliphub.files (id) on delete cascade,
  transfer_id uuid not null references cliphub.transfers (id) on delete cascade,
  idx         integer not null check (idx >= 0),
  offset_bytes bigint not null check (offset_bytes >= 0),
  size_bytes  bigint not null check (size_bytes > 0),
  object_path text not null,
  sha256      text,
  status      text not null default 'pending'
              check (status in ('pending','stored','verified','deleted')),
  unique (file_id, idx)
);

create index if not exists chunks_transfer_idx on cliphub.chunks (transfer_id);
create index if not exists chunks_file_idx on cliphub.chunks (file_id, idx);

-- ---------------------------------------------------------------------------
-- Rate limiting (token bucket per key/window, atomic)
-- ---------------------------------------------------------------------------
create table if not exists cliphub.rate_limits (
  bucket       text primary key,
  window_start timestamptz not null default now(),
  count        integer not null default 0
);

-- ---------------------------------------------------------------------------
-- Audit trail (metadata only, no file contents)
-- ---------------------------------------------------------------------------
create table if not exists cliphub.events (
  id          bigserial primary key,
  transfer_id uuid,
  kind        text not null,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists events_created_idx on cliphub.events (created_at desc);
create index if not exists events_transfer_idx on cliphub.events (transfer_id);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Reserve capacity atomically. Returns true when the reservation fits.
create or replace function cliphub.reserve_storage(p_transfer uuid, p_bytes bigint)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_free bigint;
begin
  if p_bytes is null or p_bytes <= 0 then
    return false;
  end if;

  -- serialise every capacity mutation on the single ledger row
  select (max_bytes - reserved_bytes - stored_bytes)
    into v_free
    from cliphub.capacity
   where id
     for update;

  if v_free is null or p_bytes > v_free then
    return false;
  end if;

  update cliphub.capacity
     set reserved_bytes = reserved_bytes + p_bytes,
         updated_at = now()
   where id;

  update cliphub.transfers
     set reserved_bytes = p_bytes
   where id = p_transfer;

  return true;
end;
$$;

-- Promotion after a fully verified upload: reservation becomes real storage.
create or replace function cliphub.commit_storage(p_transfer uuid, p_stored_bytes bigint)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_reserved bigint;
begin
  select reserved_bytes into v_reserved
    from cliphub.transfers
   where id = p_transfer
     for update;

  if v_reserved is null then
    return false;
  end if;

  perform 1 from cliphub.capacity where id for update;

  update cliphub.capacity
     set reserved_bytes = greatest(reserved_bytes - v_reserved, 0),
         stored_bytes   = stored_bytes + p_stored_bytes,
         updated_at     = now()
   where id;

  update cliphub.transfers
     set reserved_bytes = 0,
         stored_bytes   = p_stored_bytes,
         status         = 'ready',
         completed_at   = now()
   where id = p_transfer;

  return true;
end;
$$;

-- Give a reservation back (aborted / failed / never completed upload).
create or replace function cliphub.release_reservation(p_transfer uuid)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_reserved bigint;
begin
  select reserved_bytes into v_reserved
    from cliphub.transfers
   where id = p_transfer
     for update;

  if v_reserved is null then
    return false;
  end if;

  if v_reserved > 0 then
    perform 1 from cliphub.capacity where id for update;
    update cliphub.capacity
       set reserved_bytes = greatest(reserved_bytes - v_reserved, 0),
           updated_at = now()
     where id;
  end if;

  update cliphub.transfers
     set reserved_bytes = 0
   where id = p_transfer;

  return true;
end;
$$;

-- Account for bytes that are now physically deleted from object storage.
create or replace function cliphub.release_stored(p_transfer uuid)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_stored bigint;
begin
  select stored_bytes into v_stored
    from cliphub.transfers
   where id = p_transfer
     for update;

  if v_stored is null then
    return false;
  end if;

  if v_stored > 0 then
    perform 1 from cliphub.capacity where id for update;
    update cliphub.capacity
       set stored_bytes = greatest(stored_bytes - v_stored, 0),
           updated_at = now()
     where id;
  end if;

  update cliphub.transfers
     set stored_bytes = 0
   where id = p_transfer;

  return true;
end;
$$;

-- Claim a batch of transfers whose storage must be reclaimed.
-- Rows move to 'purging' so only one worker acts on them at a time.
create or replace function cliphub.claim_for_purge(p_limit integer default 25)
returns setof cliphub.transfers
language plpgsql
security definer
set search_path = cliphub, public
as $$
begin
  return query
  with candidate as (
    select t.id
      from cliphub.transfers t
     where (
             (t.status = 'ready'     and t.expires_at <= now())
          or (t.status = 'uploading' and t.upload_deadline <= now())
          or (t.status = 'purging'   and t.purge_attempts < 5) -- retry stuck purges
     order by t.created_at
     limit greatest(p_limit, 1)
     for update skip locked
  )
  update cliphub.transfers t
     set status = 'purging',
         purge_attempts = t.purge_attempts + 1
    from candidate c
   where t.id = c.id
  returning t.*;
end;
$$;

-- Finish a purge once object storage confirms deletion.
create or replace function cliphub.finalize_purge(p_transfer uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_stored bigint;
begin
  select stored_bytes into v_stored
    from cliphub.transfers
   where id = p_transfer
     for update;

  if v_stored is null then
    return false;
  end if;

  perform 1 from cliphub.capacity where id for update;

  update cliphub.capacity
     set stored_bytes = greatest(stored_bytes - v_stored, 0),
         reserved_bytes = reserved_bytes, -- reservations are handled by release_reservation
         updated_at = now()
   where id;

  update cliphub.transfers
     set status = 'deleted',
         stored_bytes = 0,
         deleted_at = now(),
         delete_reason = coalesce(p_reason, delete_reason, 'expired')
   where id = p_transfer;

  update cliphub.files set status = 'deleted', deleted_at = now()
   where transfer_id = p_transfer and status <> 'deleted';

  update cliphub.chunks set status = 'deleted'
   where transfer_id = p_transfer and status <> 'deleted';

  return true;
end;
$$;

-- When object deletion fails we must not lose accounting: keep the bytes but
-- park the transfer so the next sweep retries it.
create or replace function cliphub.defer_purge(p_transfer uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_attempts integer;
begin
  select purge_attempts into v_attempts
    from cliphub.transfers
   where id = p_transfer
     for update;

  update cliphub.transfers
     set status = case when coalesce(v_attempts, 0) >= 5 then 'failed' else 'ready' end,
         delete_reason = coalesce(p_reason, 'purge_failed')
   where id = p_transfer
     and status = 'purging';
  return found;
end;
$$;

-- Atomic fixed-window limiter. Returns true when the call is allowed.
create or replace function cliphub.rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_count integer;
begin
  insert into cliphub.rate_limits as rl (bucket, window_start, count)
  values (p_bucket, now(), 1)
  on conflict (bucket) do update
     set count = case
                   when rl.window_start < now() - make_interval(secs => p_window_seconds) then 1
                   else rl.count + 1
                 end,
         window_start = case
                          when rl.window_start < now() - make_interval(secs => p_window_seconds) then now()
                          else rl.window_start
                        end
  returning count into v_count;

  return v_count <= p_limit;
end;
$$;

-- Public capacity snapshot (no sensitive data).
create or replace function cliphub.capacity_snapshot()
returns jsonb
language sql
security definer
set search_path = cliphub, public
as $$
  select jsonb_build_object(
    'maxBytes',      max_bytes,
    'reservedBytes', reserved_bytes,
    'storedBytes',   stored_bytes,
    'availableBytes', max_bytes - reserved_bytes - stored_bytes,
    'updatedAt',     updated_at
  )
  from cliphub.capacity
  where id;
$$;

-- Defensive reconciliation: recompute counters from the source of truth.
create or replace function cliphub.reconcile_capacity()
returns jsonb
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_reserved bigint;
  v_stored bigint;
begin
  select coalesce(sum(case when status = 'uploading' then reserved_bytes else 0 end), 0),
         coalesce(sum(case when status in ('ready') then stored_bytes else 0 end), 0)
    into v_reserved, v_stored
    from cliphub.transfers;

  update cliphub.capacity
     set reserved_bytes = v_reserved,
         stored_bytes = v_stored,
         updated_at = now()
   where id;

  return cliphub.capacity_snapshot();
end;
$$;

-- ---------------------------------------------------------------------------
-- Lock the schema down: nothing is reachable with the anon key.
-- service_role bypasses RLS and is only used server-side.
-- ---------------------------------------------------------------------------
alter table cliphub.capacity   enable row level security;
alter table cliphub.transfers  enable row level security;
alter table cliphub.files      enable row level security;
alter table cliphub.chunks     enable row level security;
alter table cliphub.rate_limits enable row level security;
alter table cliphub.events     enable row level security;

revoke all on all tables    in schema cliphub from anon, authenticated;
revoke all on all sequences in schema cliphub from anon, authenticated;
revoke all on schema cliphub from anon, authenticated;

revoke execute on all functions in schema cliphub from anon, authenticated, public;

grant usage on schema cliphub to service_role;
grant all on all tables in schema cliphub to service_role;
grant all on all sequences in schema cliphub to service_role;
grant execute on all functions in schema cliphub to service_role;

-- ---------------------------------------------------------------------------
-- Private storage bucket. No public access, no anon policies at all:
-- every object is only reachable through short-lived signed URLs minted
-- server-side with the service role.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clipbridge-files', 'clipbridge-files', false, 41943040, null)
on conflict (id) do update
  set public = false,
      file_size_limit = 41943040;

comment on schema cliphub is 'ClipBridge: zero-cost original-quality video transfer (900 MiB cap, 12 h retention)';
