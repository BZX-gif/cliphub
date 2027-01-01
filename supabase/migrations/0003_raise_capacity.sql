-- ClipBridge / BlazeZoneX — raise the application storage ceiling.
--
-- The original 400 MB cap was a deliberate safety margin under the Supabase
-- Free 1 GB object-storage allowance. Because space is released the moment a
-- recipient confirms a download (or the 12 h timer fires), that allowance is
-- *reusable*, so the fast path ("send 2 GB of clips in a day") needs the
-- ceiling to be as close to the free allowance as is still safe.
--
-- New policy:
--   * ledger ceiling     900 MiB  (943,718,400 B) — 100 MiB of headroom left
--                                  under the provider's 1 GB allowance for
--                                  objects orphaned by a failed sweep;
--   * one upload         600 MiB  (629,145,600 B) — enforced in the app
--                                  (MAX_UPLOAD_BYTES), keeps a single transfer
--                                  well short of the whole ledger so a second
--                                  transfer can still be created.
--
-- Cheap first step, so the live app can raise the ceiling without a redeploy:
--   select public.cliphub_set_capacity_bytes(943718400);
-- (The app calls the same function on /api/status, so both stay in sync.)

-- ---------------------------------------------------------------------------
-- Safe setter: clamps the requested ceiling to a hard maximum and refuses to
-- shrink below what is already stored (that would violate the CHECK).
-- ---------------------------------------------------------------------------
create or replace function cliphub.set_capacity_bytes(p_max_bytes bigint)
returns jsonb
language plpgsql
security definer
set search_path = cliphub, public
as $$
declare
  v_in_use bigint;
begin
  if p_max_bytes is null or p_max_bytes <= 0 then
    raise exception 'max_bytes must be positive';
  end if;

  -- 950 MiB absolute maximum: never more than the free 1 GB allowance.
  if p_max_bytes > 996147200 then
    p_max_bytes := 996147200;
  end if;

  perform 1 from cliphub.capacity where id for update;

  select reserved_bytes + stored_bytes into v_in_use from cliphub.capacity where id;
  if p_max_bytes < v_in_use then
    raise exception 'max_bytes (%) is below bytes currently in use (%)', p_max_bytes, v_in_use;
  end if;

  update cliphub.capacity
     set max_bytes  = p_max_bytes,
         updated_at = now()
   where id;

  return cliphub.capacity_snapshot();
end;
$$;

revoke all on function cliphub.set_capacity_bytes(bigint) from public;

-- ---------------------------------------------------------------------------
-- Apply the new ceiling to the existing ledger row.
-- ---------------------------------------------------------------------------
select cliphub.set_capacity_bytes(943718400); -- 900 MiB

-- ---------------------------------------------------------------------------
-- PostgREST wrapper (service_role only, same pattern as 0002).
-- ---------------------------------------------------------------------------
create or replace function public.cliphub_set_capacity_bytes(p_max_bytes bigint)
returns jsonb language sql security definer set search_path = cliphub, public
as $$ select cliphub.set_capacity_bytes(p_max_bytes) $$;

revoke all on function public.cliphub_set_capacity_bytes(bigint) from anon, authenticated, public;
grant execute on function public.cliphub_set_capacity_bytes(bigint) to service_role;

notify pgrst, 'reload schema';
