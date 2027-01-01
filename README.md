# ClipBridge

**Your clips. Full quality. No compromise.**

ClipBridge sends original iPhone recordings **and photos** to an Android phone (or any device) **without touching a
single byte of the media stream**. No transcoding, no HEVC→H.264 conversion, no HDR stripping, no resolution or
frame-rate changes, no JPEG re-encode. Files are password-protected, self-destruct after 12 hours, and live inside a hard **900 MB** application
storage ceiling that costs **exactly $0** to run — and because space is recycled the moment you confirm a transfer,
that 900 MB is reusable all day long.

- Live app: **https://clipbridge-seven.vercel.app**
- Limits & provider allowances rendered by the app itself: `/limits`

---

## Table of contents

1. [What it does](#what-it-does)
2. [Stack](#stack)
3. [How original bytes survive](#how-original-bytes-survive)
4. [Storage accounting (the 900 MB ceiling)](#storage-accounting-the-900-mb-ceiling)
5. [Security model](#security-model)
6. [Pages](#pages)
7. [API](#api)
8. [Local development](#local-development)
9. [Deployment](#deployment)
10. [Scheduled cleanup](#scheduled-cleanup)
11. [Tests](#tests)
12. [Documentation](#documentation)
13. [Known limits](#known-limits)

---

## What it does

| Requirement | Implementation |
| --- | --- |
| Original-quality transfer | Objects are opaque byte sequences; there is no encoder anywhere in the codebase |
| iPhone formats (MOV, MP4, HEVC/H.265, H.264, 10-bit HDR) | Accepted by extension + MIME sniffing, stored verbatim (`isAcceptableVideo`) |
| Photos (JPEG, HEIC/HEIF, PNG, WebP, GIF, AVIF) | Same pipeline as videos — same chunking, checksums, private bucket, 12 h expiry (`isAcceptableImage` / `isAcceptableMedia`) |
| 900 MB active storage, never exceeded | Postgres ledger with `SELECT … FOR UPDATE` reservations and a `CHECK` constraint |
| Reserve before upload, release on failure/expiry | `cliphub_reserve_storage` / `release_reservation` / `finalize_purge` |
| Simultaneous uploads safe | One row lock serialises every reservation; verified with a race test |
| Password-protected transfers | scrypt (N=16384, r=8, p=1) with a per-transfer salt |
| Short-lived signed URLs | Supabase Storage signed upload URLs (~30 min) and signed download URLs (60 min) |
| Direct browser → storage | The browser PUTs segments straight to object storage; no file bytes touch Vercel |
| 12-hour automatic deletion | Sweep via pg_cron → `/api/cleanup`, plus lazy expiry on link access, plus a daily Vercel cron |
| Manual deletion | Owner "Delete now" and recipient "I have them — delete now" |
| Checksum verification | SHA-256 per stored segment, computed in the browser at upload, re-verified during download |
| No public bucket, no exposed credentials | Private bucket, zero anon policies, service key server-side only |
| Rate limiting | Atomic SQL fixed-window counters per IP/transfer |

## Stack

| Layer | Choice | Plan | Card required |
| --- | --- | --- | --- |
| Frontend / SSR | Next.js 16 (App Router, React 19, TypeScript) | — | — |
| Hosting | Vercel | Hobby (free) | No |
| Metadata + accounting | Supabase Postgres | Free (500 MB) | No |
| Object storage | Supabase Storage (private bucket) | Free (1 GB, 50 MB/object) | No |
| Cleanup scheduler | `pg_cron` + `pg_net` (in Postgres) + Vercel cron | Free | No |

> **Deviation from the brief, and why.** The brief suggested Cloudflare R2. R2's free tier requires a **payment
> method on file** before the service can be enabled, even if usage never leaves the free allowance. That conflicts
> with the zero-paid-storage directive, so ClipBridge uses Supabase Storage instead (no card, 1 GB free) and works
> around its 50 MB per-object cap by storing files as ordered 32 MB segments. Details and sources:
> [`docs/FREE_TIER.md`](docs/FREE_TIER.md).

## How original bytes survive

```
iPhone file (e.g. 412 MB HEVC 4K HDR .MOV)
        │  browser slices into 32 MiB segments (no decoding, no re-encoding)
        ├─ sha256(segment) computed with WebCrypto, kept for later verification
        ├─ PUT → signed URL → private object (t/{transfer}/{file}/{0007})
        ▼
Postgres: file/chunk metadata, sizes, digests, reservation
        ▼
Recipient: service worker streams segments back in order inside ONE HTTP response
        │  Content-Length = original size, byte-range support = resumable
        ├─ every fully-fetched segment is re-hashed and compared before it is flushed
        └─ mismatch → download aborts instead of saving corrupted bytes
```

Nothing between those two arrows parses a container, reads a codec, or re-muxes a frame. The only transformation in
the whole system is `File.slice()` — a zero-copy view — and `Blob` reassembly on the way out.

## Storage accounting (the 900 MB ceiling)

`schema cliphub` (exposed through `public.cliphub_*` views) holds a **single capacity row**:

```
max_bytes = 943,718,400          -- 900 MiB, our own policy, not the provider's allowance
reserved_bytes                    -- space promised to uploads still in flight
stored_bytes                      -- bytes physically present in object storage
CHECK (reserved_bytes + stored_bytes <= max_bytes)
```

* `POST /api/transfers` computes the total **server-side** from the client's file list, then calls
  `cliphub_reserve_storage(transfer_id, bytes)`, which locks the ledger row (`FOR UPDATE`), compares the request
  against what is free, and either reserves or returns `false` → HTTP `507 capacity_exceeded`.
* Reservations are held for at most **45 minutes** (`upload_deadline`); a sweep releases abandoned ones.
* On finalize the reservation is converted to `stored_bytes` (`cliphub_commit_storage`), only after every segment has
  been HEAD-checked for the exact expected size.
* Deletion of any kind goes through `purgeTransfer`: objects are deleted first, and **capacity is released only when
  storage confirms removal** (`finalize_purge`). If the provider errors, accounting is left untouched and the transfer
  is retried by the next sweep (`defer_purge`), so the app can never over-promise space.
* `cliphub_reconcile_capacity()` rebuilds the counters from the transfer table if anything ever drifts.

## Security model

| Threat | Control |
| --- | --- |
| Guessing links | 18-byte (144-bit) base64url transfer ids, `noindex`, `no-referrer` |
| Password theft from DB | scrypt with random 16-byte salt, constant-time compare, NFC normalised |
| Password brute force | 25 unlock attempts / 10 min per transfer **and** per IP, plus an attempt counter |
| Unauthorised deletion | Owner actions need the bearer upload token (SHA-256 stored); recipient actions need an HMAC grant scoped to that transfer; ids are re-checked against `transfer_id` in SQL before any delete |
| Cross-transfer deletion | Confirmation filters files by `transfer_id`; mismatched grants are rejected before any storage call (tested) |
| Storage credential leak | Service role key is server-only; browsers only receive single-object signed URLs (tested in unit tests) |
| Public bucket access | Bucket `clipbridge-files` is private, zero policies, anon privileges revoked |
| Tampered download | Per-segment SHA-256 verification in the service worker |
| Forged grant | HMAC-SHA256 over the payload, versioned, expiry-checked, tamper-tested |
| Metadata scraping | Pre-unlock "peek" endpoint exposes only count/size/expiry — never names, digests or URLs |

## Pages

1. `/` — homepage: live storage meter, 900 MB ceiling, original-quality promise, 12-hour retention
2. `/upload` — file selection, capacity check, password creation
3. `/upload/progress` — direct-to-storage upload with per-file and per-segment progress, resume and cancel
4. `/sent/[id]` — transfer created: link, password, copy actions, countdown, delete now
5. `/t/[id]` — password-protected recipient view
6. `/t/[id]/download/[fileId]` — download progress, integrity status, confirmation
7. `/expired` — expired / deleted state
8. `/limits` — quota transparency for users and operators

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/status` | public capacity snapshot |
| `POST` | `/api/transfers` | validate + reserve + create transfer (returns upload token) |
| `POST` | `/api/transfers/:id/upload-urls` | mint signed upload URLs (owner token, ≤64 at a time) |
| `POST` | `/api/transfers/:id/finalize` | verify object sizes, store digests, promote reservation |
| `POST` | `/api/transfers/:id/abort` | cancel + release reservation |
| `GET` | `/api/transfers/:id/peek` | non-sensitive metadata for the lock screen |
| `POST` | `/api/transfers/:id/unlock` | password → HMAC download grant (45 min) |
| `POST` | `/api/transfers/:id/session` | restore a recipient session from a grant |
| `POST` | `/api/download/:id/manifest` | signed per-segment download URLs for one file |
| `POST` | `/api/transfers/:id/confirm` | recipient confirms → delete those files → release space |
| `DELETE` | `/api/transfers/:id` | owner manual delete |
| `GET/POST` | `/api/cleanup` | scheduled sweep (secret required) |
| `GET` | `/api/health` | DB + storage probe |
| `ANY` | `/api/admin/selftest?mode=…` | destructive-but-self-cleaning end-to-end tests (secret required) |

## Local development

```bash
npm install
cp .env.example .env.local     # fill in the values
npm run dev                    # http://localhost:3000
npm test                       # unit tests (32)
npm run typecheck
```

`npm test` compiles the pure logic (limits, chunking, filenames, hashing, grants, service-worker range handling)
with `tsc` and runs it through `node --test` (44 tests).

### Limits at a glance

| Limit | Value | Where it lives |
| --- | --- | --- |
| Live storage ceiling (all transfers together) | 900 MiB | `MAX_TOTAL_BYTES` + `cliphub.capacity.max_bytes` |
| One upload / one transfer | 600 MiB | `MAX_UPLOAD_BYTES` |
| One file | 600 MiB | `MAX_FILE_BYTES` |
| Files per transfer | 10 | `MAX_FILES_PER_TRANSFER` |
| Stored object size | 32 MiB segments | `CHUNK_SIZE` (provider caps one object at 50 MB) |
| Retention | 12 h | `RETENTION_HOURS` |

Space is **reusable, not rationed**: confirming a download (or the 12 h timer) returns the bytes to the ledger
immediately, so the practical throughput is "as much as you like, one transfer at a time".

## Deployment

1. Create a Supabase project (free) and run `supabase/migrations/0001_clipbridge.sql` then
   `0002_postgrest_bridge.sql` (SQL editor or `supabase db push`). The second migration keeps what the connector
   cannot configure by hand: it publishes `public.cliphub_*` views for PostgREST and revokes anon access.
2. Create a private bucket named `clipbridge-files` (the migration also does this).
3. Deploy to Vercel (Hobby) with the environment variables below.
4. Schedule cleanup — see [Scheduled cleanup](#scheduled-cleanup).

### Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | server | project base URL |
| `NEXT_PUBLIC_SUPABASE_URL` | browser | project base URL for signed-URL PUTs |
| `SUPABASE_SERVICE_ROLE_KEY` | server (secret) | PostgREST + Storage admin |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | browser | sent on signed PUTs; grants nothing on its own |
| `CLIPBRIDGE_SECRET` | server (secret) | HMAC key for download grants (`openssl rand -base64 48`) |
| `CLIPBRIDGE_CLEANUP_SECRET` | server (secret) | authorises `/api/cleanup` and the self-test suite |
| `CRON_SECRET` | server (secret) | must equal `CLIPBRIDGE_CLEANUP_SECRET`; Vercel cron sends it |
| `CLIPBRIDGE_APP_URL` | server | canonical origin for metadata |

## Scheduled cleanup

Primary (every 15 minutes, free, runs inside Postgres):

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'clipbridge-cleanup',
  '*/15 * * * *',
  $job$
    select net.http_post(
      url := 'https://YOUR-APP.vercel.app/api/cleanup',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer YOUR_CLEANUP_SECRET'),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $job$
);
```

Backup: `vercel.json` schedules `/api/cleanup` daily (Hobby allows one run per day). A third safety net is lazy
expiry: opening an expired link purges it immediately.

## Tests

* 32 unit tests: `npm test`
* End-to-end against the real provider (runs in production, cleans up after itself):
  `/api/admin/selftest?mode=storage|lifecycle|guards|concurrency|capacity|expiry|mismatch`
* Full matrix, results and the manual device checklist: [`docs/TESTING.md`](docs/TESTING.md)

## Documentation

* [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — request flows, data model, failure handling
* [`docs/FREE_TIER.md`](docs/FREE_TIER.md) — verified quotas, billing requirements, assumptions, exhaustion policy
* [`docs/TESTING.md`](docs/TESTING.md) — test matrix and results
* [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — step-by-step deployment and operations runbook
* [`docs/FINAL_REPORT.md`](docs/FINAL_REPORT.md) — delivery report: what shipped, what passed, what is unverified

## Known limits

These are honest constraints of a $0 budget, not bugs:

* **Total live storage is 900 MB** by policy, and **one transfer is capped at 600 MB** (the provider allows 1 GB; the
  gap is deliberate headroom for objects in flight during a failed sweep). The ceiling is reusable: confirming a
  transfer returns its bytes instantly, so there is no daily quota — only "one transfer in flight" at a time.
* **12-hour retention.** It is not possible to keep files longer without exceeding free storage.
* **Transfers are single-recipient-friendly but not single-use**: the link works until it expires or is confirmed;
  there is no per-download counter.
* **No resumable *upload* across page reloads.** An interrupted upload resumes within the same tab; a reload loses the
  in-memory file selection (iOS does not let a web app re-read a Photos item without user interaction).
* **Supabase free projects pause after 7 days of inactivity** — see the runbook for the 1-minute unwrap.
* **Function region**: `bom1` (Mumbai) to sit next to the database; the first request after idle may take ~1s.
* Cross-device verification (iPhone Safari / Android Chrome) must be done manually — see the checklist in
  `docs/TESTING.md`.
