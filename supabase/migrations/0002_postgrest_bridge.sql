-- ClipBridge: expose the core objects to PostgREST.
--
-- The core lives in the `cliphub` schema (see 0001). Hosted Supabase only
-- exposes `public`, `storage` and `graphql_public` to PostgREST, and adding a
-- schema to the exposed list is a dashboard-only setting. Rather than mutate
-- another app's project configuration, we publish a narrow, prefixed interface:
--
--   * updatable views  public.cliphub_<table>  (security_invoker = true, so the
--     caller's own RLS still applies — and service_role is the only role with
--     privileges on them, while anon/authenticated are explicitly revoked),
--   * SECURITY DEFINER wrappers for the capacity/purge functions.
--
-- Nothing else in the `public` schema is touched.

-- ------------------------------------------------------------------ views ---
create or replace view public.cliphub_capacity   with (security_invoker = true) as select * from cliphub.capacity;
create or replace view public.cliphub_transfers  with (security_invoker = true) as select * from cliphub.transfers;
create or replace view public.cliphub_files      with (security_invoker = true) as select * from cliphub.files;
create or replace view public.cliphub_chunks     with (security_invoker = true) as select * from cliphub.chunks;
create or replace view public.cliphub_rate_limits with (security_invoker = true) as select * from cliphub.rate_limits;
create or replace view public.cliphub_events     with (security_invoker = true) as select * from cliphub.events;

-- ------------------------------------------------------------- rpc wrappers --
create or replace function public.cliphub_reserve_storage(p_transfer uuid, p_bytes bigint)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.reserve_storage(p_transfer, p_bytes) $$;

create or replace function public.cliphub_commit_storage(p_transfer uuid, p_stored_bytes bigint)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.commit_storage(p_transfer, p_stored_bytes) $$;

create or replace function public.cliphub_release_reservation(p_transfer uuid)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.release_reservation(p_transfer) $$;

create or replace function public.cliphub_release_stored(p_transfer uuid)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.release_stored(p_transfer) $$;

create or replace function public.cliphub_claim_for_purge(p_limit integer default 25)
returns setof cliphub.transfers language sql security definer set search_path = cliphub, public
as $$ select * from cliphub.claim_for_purge(p_limit) $$;

create or replace function public.cliphub_finalize_purge(p_transfer uuid, p_reason text)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.finalize_purge(p_transfer, p_reason) $$;

create or replace function public.cliphub_defer_purge(p_transfer uuid, p_reason text)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.defer_purge(p_transfer, p_reason) $$;

create or replace function public.cliphub_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean language sql security definer set search_path = cliphub, public
as $$ select cliphub.rate_limit(p_bucket, p_limit, p_window_seconds) $$;

create or replace function public.cliphub_capacity_snapshot()
returns jsonb language sql security definer set search_path = cliphub, public
as $$ select cliphub.capacity_snapshot() $$;

create or replace function public.cliphub_reconcile_capacity()
returns jsonb language sql security definer set search_path = cliphub, public
as $$ select cliphub.reconcile_capacity() $$;

-- --------------------------------------------------------------- privileges --
revoke all on public.cliphub_capacity, public.cliphub_transfers, public.cliphub_files,
              public.cliphub_chunks, public.cliphub_rate_limits, public.cliphub_events
  from anon, authenticated;

grant all on public.cliphub_capacity, public.cliphub_transfers, public.cliphub_files,
             public.cliphub_chunks, public.cliphub_rate_limits, public.cliphub_events
  to service_role;

-- inserts into the base tables use these sequences
grant usage, select on sequence cliphub.chunks_id_seq to service_role;
grant usage, select on sequence cliphub.events_id_seq to service_role;

do $$
declare
  fn text;
begin
  for fn in
    select format('public.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'cliphub\_%'
  loop
    execute format('revoke execute on function %s from anon, authenticated, public', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

notify pgrst, 'reload schema';
