# Deployment & operations runbook

Everything below uses free tiers only. No step requires a payment method.

## 1. Database (Supabase Free)

1. Create (or reuse) a Supabase project. **Free plan limit: 2 active projects per organisation** — this deployment
   reuses an existing project and adds an isolated `cliphub` schema, so nothing else in the project is touched.
2. Run the migrations in order in the SQL editor (or `supabase db push`):
   * `supabase/migrations/0001_clipbridge.sql` — schema, tables, capacity functions, private bucket, grants
   * `supabase/migrations/0002_postgrest_bridge.sql` — `public.cliphub_*` views + RPC wrappers so PostgREST can reach
     the core without exposing a custom schema
   * `supabase/migrations/0003_raise_capacity.sql` — raises the ledger ceiling from 400 MiB to 900 MiB and installs
     `public.cliphub_set_capacity_bytes(bigint)`. **Existing installs only need this one**, and it can be run on its
     own (`select public.cliphub_set_capacity_bytes(943718400);`) to raise the live ceiling without a redeploy. The
     app also self-heals: whenever it sees `max_bytes` out of step with `MAX_TOTAL_BYTES` it calls the same function
     once, so a deploy alone is enough once the function exists.
3. Confirm the bucket exists and is private:

   ```sql
   select id, public, file_size_limit from storage.buckets where id = 'clipbridge-files';
   -- clipbridge-files | false | 41943040
   ```
4. Confirm anon has nothing:

   ```sql
   select has_table_privilege('anon','public.cliphub_transfers','select');      -- false
   select has_function_privilege('anon','public.cliphub_capacity_snapshot()','execute'); -- false
   ```

## 2. Hosting (Vercel Hobby)

1. Import the repository, framework preset **Next.js**.
2. Add the environment variables from the README table (`SUPABASE_SERVICE_ROLE_KEY`, `CLIPBRIDGE_SECRET`,
   `CLIPBRIDGE_CLEANUP_SECRET`, `CRON_SECRET` as *sensitive*; the two `NEXT_PUBLIC_*` values as plain).
3. Deploy. `vercel.json` pins the function region to `bom1` (Mumbai) so the functions sit next to the database.
4. Record the production URL and set `CLIPBRIDGE_APP_URL` to it, then redeploy.
5. Health check: `GET /api/health` must return `{"ok":true,…}`.

## 3. Cleanup schedule

Primary sweep (every 15 minutes) inside Postgres:

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'clipbridge-cleanup',
  '*/15 * * * *',
  $job$
    select net.http_post(
      url := 'https://YOUR-APP.vercel.app/api/cleanup',
      headers := jsonb_build_object(
        'Content-Type','application/json',
        'Authorization','Bearer YOUR_CLIPBRIDGE_CLEANUP_SECRET'
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $job$
);
```

Inspect / remove:

```sql
select * from cron.job;
select * from cron.job_run_details order by start_time desc limit 20;
select cron.unschedule('clipbridge-cleanup');
```

Vercel cron (`vercel.json`) provides a daily second sweep; on Hobby, crons may run at most once per day.

## 4. Verify the deployment

```bash
# public metadata
curl -s https://YOUR-APP/api/status

# real end-to-end run against the provider (self-cleaning)
curl -s -X POST "https://YOUR-APP/api/admin/selftest?mode=lifecycle" \
  -H "Authorization: Bearer $CLIPBRIDGE_CLEANUP_SECRET"
```

Modes: `storage`, `lifecycle`, `guards`, `concurrency`, `capacity`, `expiry`, `mismatch`. Each returns
`{"ok":true,"steps":[…]}` and restores the ledger to its previous state.

## 5. Operations

| Situation | Action |
| --- | --- |
| Supabase project paused (7 days idle) | Dashboard → **Restore project** (takes ~1 min). No data is lost; uploads resume automatically. |
| Sweep failing | `select * from public.cliphub_transfers where status in ('purging','failed');` then re-run `/api/cleanup`. Bytes stay counted until storage confirms deletion. |
| Ledger looks wrong | `select public.cliphub_reconcile_capacity();` recomputes from the transfer table. |
| Need to free space now | Delete test transfers via the owner UI, or `select public.cliphub_claim_for_purge(25);` + `POST /api/cleanup`. |
| Rotate signing secret | Change `CLIPBRIDGE_SECRET` in Vercel → redeploy. Outstanding grants stop working; files are unaffected. |
| Rotate service key | Supabase → API keys → new `service_role` → update Vercel → redeploy. |

## 6. Cost guardrails

* Hobby plan, no card on file → no automatic charges are possible; exceeding a limit pauses the feature instead.
* Application ceiling 900 MiB ≪ 1 GB storage allowance, so storage cannot cross the free threshold.

### Changing the ceiling later

```sql
-- raise (or lower) the live ceiling; refuses to go below bytes already stored
select public.cliphub_set_capacity_bytes(943718400);  -- 900 MiB, the current policy
select cliphub.capacity_snapshot();                   -- verify
```

Then set `MAX_TOTAL_BYTES` / `MAX_UPLOAD_BYTES` in `src/lib/config.ts` to the same numbers and redeploy — the app
keeps the two in sync from then on. Never set the ceiling above ~950 MiB: the free allowance is 1 GB.
* File bytes bypass Vercel entirely, so function/transfer quotas are used only for JSON metadata.
* No paid add-ons are enabled: no image optimisation service, no analytics, no third-party upload service.
