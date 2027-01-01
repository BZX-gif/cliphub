# Architecture

```
┌─────────────────────────── Browser (iPhone / Android) ───────────────────────────┐
│  /upload ── File.slice(32 MiB) ── WebCrypto SHA-256 ──► PUT signed URL           │
│  /t/[id] ── password ──► grant (HMAC, 45 min)                                     │
│  /t/[id]/download ── service worker /download-sw.js ── reassembles segments       │
│                                  ├─ verifies every segment digest                │
│                                  └─ one HTTP response w/ ranges + Content-Length   │
└───────────────┬──────────────────────────────────────────────┬────────────────────┘
                │ JSON (metadata only)                         │ file bytes (direct)
      ┌─────────▼──────────┐                          ┌────────▼─────────────┐
      │ Vercel (Next.js)   │  service role key        │ Supabase Storage     │
      │ API routes         │ ───────────────────────► │ private bucket       │
      │  - capacity gate   │   mint signed URLs       │ clipbridge-files     │
      │  - password verify │                           └──────────────────────┘
      │  - grant issue     │
      └─────────┬──────────┘
                │ PostgREST (service role)
      ┌─────────▼──────────────────────────────────────┐
      │ Supabase Postgres — schema cliphub             │
      │ capacity ledger · transfers · files · chunks   │
      │ rate limits · events · SQL sweeper (pg_cron)   │
      └────────────────────────────────────────────────┘
```

No file byte ever passes through Vercel: uploads PUT straight to storage, downloads are read by the recipient's
browser (via the service worker) straight from storage.

## Why segments?

Supabase's free plan caps a single object at 50 MB, and that limit cannot be raised without a paid plan. A 600 MB
iPhone clip therefore cannot be one object. ClipBridge stores it as ordered 32 MiB segments under
`t/{transferId}/{fileId}/{0000..}` and reassembles them on download:

* `planChunks(size)` is deterministic and gapless — offsets always sum to the exact file size (unit tested).
* The service worker maps a browser `Range` request onto the right segments, so pause/resume works per HTTP semantics.
* Each segment keeps its own SHA-256, computed in the browser from the exact bytes uploaded, so integrity is verified
  per byte range rather than as one opaque blob.

## Data model (`cliphub` schema, published to PostgREST as `public.cliphub_*` views)

```
capacity(id=true, max_bytes, reserved_bytes, stored_bytes, CHECK sum <= max_bytes)

transfers(id uuid, public_id text unique, upload_secret_hash, password_hash, status,
          chunk_size, file_count, declared_bytes, reserved_bytes, stored_bytes,
          created_at, upload_deadline, expires_at, completed_at, recipient_confirmed_at,
          deleted_at, delete_reason, failed_attempts, purge_attempts, client_fingerprint)

files(id uuid, transfer_id → transfers, position, name, mime, size_bytes, chunk_count,
      sha256, status, verified_at, deleted_at)          unique(transfer_id, position)

chunks(id bigserial, file_id → files, transfer_id → transfers, idx, offset_bytes,
       size_bytes, object_path, sha256, status)          unique(file_id, idx)

rate_limits(bucket pk, window_start, count)
events(id, transfer_id, kind, detail jsonb, created_at)
```

Statuses: `uploading → ready → purging → deleted`, with `failed` for purges that exhausted retries.

## Lifecycle

### 1. Create (`POST /api/transfers`)

1. Validate shape, password policy, ≤10 files, per-file ≤600 MiB, per-transfer ≤600 MiB (all server-side).
2. Rate limit by IP (`12 / hour`).
3. Snapshot capacity; reject early if the request obviously cannot fit.
4. Insert the transfer row, then `cliphub_reserve_storage(transfer_id, bytes)`:
   `SELECT (max_bytes - reserved_bytes - stored_bytes) … FOR UPDATE` → compare → update ledger + transfer row.
   Two simultaneous uploads, each just over half of the free space: exactly one wins (test `mode=concurrency`).
5. Persist file rows and chunk rows (paths, offsets, sizes), return the upload token (shown once, stored as SHA-256).

### 2. Upload (`POST …/upload-urls`, then browser PUTs)

* Owner token required; upload window is 45 minutes.
* Signed upload URLs are minted per segment, ≤64 per request, valid ~30 minutes, single use.
* The client slices the file, hashes each segment with WebCrypto, PUTs it with XHR progress, retries with a **fresh
  URL** on failure (signed URLs are single-use).

### 3. Finalize (`POST …/finalize`)

* All declared sizes must match the reserved sizes.
* **Every chunk object is HEAD-checked** for existence and exact byte length; a single mismatch returns `409` with the
  list of missing segments, and the transfer stays `uploading` (resumable, never published).
* Digests are stored, files become `verified`, and `cliphub_commit_storage` moves the reservation into `stored_bytes`.

### 4. Unlock (`POST …/unlock`)

* Rate limited per transfer **and** per IP (25 / 10 min).
* scrypt verify (constant time). Failure increments `failed_attempts` and returns `401`; success resets it and mints a
  grant: `v1.<base64url(payload)>.<hmac>` with `{t, iat, exp, n, p}` — no password material inside.

### 5. Download (`POST /api/download/:id/manifest`)

* Grant must be valid, unexpired, and scoped to the same transfer.
* Returns one signed read URL per segment (60 min) plus sizes/offsets/digests.
* The service worker reassembles them into a single streamed response: `Content-Length` = original size,
  `Content-Disposition` = original filename, `Accept-Ranges: bytes` = resumable, `Content-Range` on `206`.
* Each fully fetched segment is hashed and compared before being flushed; a mismatch **errors the stream** instead of
  writing bad bytes.

### 6. Deletion

| Trigger | Path |
| --- | --- |
| Recipient confirms | `POST …/confirm` → objects deleted → `finalize_purge` → capacity released |
| Owner deletes | `DELETE /api/transfers/:id` → same purge path |
| Upload abandoned (45 min) | sweeper claims it, releases the reservation, deletes partial objects |
| Expiry (12 h) | sweeper claims it, deletes objects, releases stored bytes |
| Link opened after expiry | lazy purge on the spot |

Ordering matters: **objects are deleted before capacity is released.** If the provider fails to confirm a deletion,
`defer_purge` keeps the bytes counted and the transfer is retried (up to 5 attempts) — the app under-promises space
rather than over-promising it.

## Failure handling

| Failure | Behaviour |
| --- | --- |
| Database unreachable | `503 database_error`, uploads blocked, no partial reservations (reservation is one statement) |
| Storage unreachable | `503 storage_error`; uploads can retry, nothing is released early |
| Segment upload fails | Client retries 4× with backoff and fresh URLs; finalize then verifies sizes |
| Object truncated | Finalize refuses (`409`) with `size_mismatch`; transfer stays unpublished |
| Signed URL expired | Client requests a new URL and resumes |
| Sweep cannot delete | Accounting frozen, retried next sweep; after 5 tries status becomes `failed` and the incident is logged in `cliphub_events` |
| Crash mid-request | Reservations and status transitions are single SQL statements; the sweeper resolves leftovers |

## Cleanup scheduling

* **Primary:** `pg_cron` every 15 minutes → `pg_net` → `POST /api/cleanup` (secret header). Lives inside the free
  Supabase project, so it also works when nobody visits the site.
* **Backup:** Vercel cron daily (Hobby restricted to one run/day) hitting the same endpoint with `CRON_SECRET`.
* **Immediate:** expired links purge on access; owner/recipient actions purge on demand.

## Security posture

* Private bucket, zero anon policies, anon privileges revoked on every ClipBridge table (verified with
  `has_table_privilege`).
* Service role key only in server env; browsers receive single-object signed URLs.
* `noindex`/`no-referrer` on all transfer pages; transfer ids are 144-bit random.
* `X-Frame-Options: DENY`, `nosniff`, strict `Referrer-Policy`, no third-party scripts.
* No password or grant is ever placed in a server log; events store hashed IP fingerprints only.
