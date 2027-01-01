# ClipBridge — final report

**Date:** 16 December 2026
**Deployment:** https://clipbridge-seven.vercel.app (Vercel production, Hobby plan)
**Branch:** `arena/1c2fbbda-cliphub` · **HEAD at report time:** `8ee03b2`

---

## 1. What was built

ClipBridge is a private, zero-cost video relay for sending original iPhone recordings to an Android phone.

* **Original bytes only.** No encoder exists in the dependency tree. Files are sliced into 32 MiB segments by the
  browser with `File.slice()`, uploaded straight to object storage, and reassembled byte-for-byte on download by a
  service worker. MOV, MP4, HEVC/H.265, H.264, 4K and 10-bit HDR all travel as opaque bytes.
* **Integrity is proven, not assumed.** SHA-256 is computed per segment in the browser at upload, stored, and
  re-verified during download. A mismatch aborts the stream instead of writing corrupt bytes.
* **Password-protected, private links.** 144-bit transfer ids, scrypt password hashes, 45-minute HMAC download
  grants, 60-minute signed read URLs, private bucket with no anonymous access.
* **Hard 900 MB ceiling.** Enforced in Postgres with row-locked reservations and a `CHECK` constraint, not in the
  browser. Reservations are released on failure, abort and abandonment; stored bytes are released only after storage
  confirms deletion.
* **12-hour self-destruction.** Three cleanup paths: `pg_cron` every 15 minutes, a daily Vercel cron as backup, and a
  lazy purge the moment an expired link is opened. Recipients also get an explicit "I have them — delete now" button,
  and the sender can delete on demand. Nothing is ever deleted by starting a download.
* **Designed UI.** Black/white, Apple-flavoured, responsive, with real upload and download progress, resume, expiry
  countdown and a live storage meter.

## 2. Stack (as actually deployed)

| Layer | Technology | Plan | Card required | In use |
| --- | --- | --- | --- | --- |
| Frontend + API | Next.js 16 (App Router, React 19, TypeScript) on Vercel | Hobby | No | Yes |
| Database / ledger / rate limits | Supabase Postgres (`cliphub` schema) | Free | No | Yes |
| **Object storage** | **Supabase Storage**, private bucket `clipbridge-files` | Free (1 GB, 50 MB/object) | No | **Yes** |
| Scheduler | `pg_cron` + `pg_net` inside Supabase, plus Vercel cron | Free | No | Yes |
| Encryption / hashing | Node `crypto` (scrypt, HMAC-SHA256, SHA-256) + WebCrypto in the browser | — | — | Yes |

**Deviation from the brief:** the brief proposed Cloudflare R2 + Workers + D1. R2 cannot be enabled without a payment
method on file, which directly conflicts with the zero-paid-storage requirement, and no Cloudflare credentials existed
in this environment regardless. Supabase Storage (no card, 1 GB free) is used instead; its 50 MB per-object cap is
worked around with 32 MiB segments. This is documented in `docs/FREE_TIER.md`.

## 3. Verified free-tier limits (checked 2026-12-16)

| Service | Verified allowance | Billing requirement |
| --- | --- | --- |
| Vercel Hobby | 100 GB fast data transfer, 1M function invocations, 4 CPU-hours, 300 s max duration, cron **once per day**, one function region (set to `bom1`) | None. No card on the account. Overages **pause** the feature instead of billing. |
| Supabase Free | 1 GB file storage, **50 MB max object**, 5 GB egress + 5 GB cached, 500 MB database, 500k edge invocations, 2 active projects, pauses after 7 days idle | None, no card. Free plan cannot buy extra capacity. |
| Supabase `pg_cron` / `pg_net` | Included on Free | None |
| Cloudflare R2 | 10 GB-month, 1M Class A / 10M Class B, zero egress | **Card or PayPal required to enable** → rejected |

Usage assumptions and the exhaustion policy (uploads disable themselves, nothing is billed) are in
`docs/FREE_TIER.md`. Worst-case monthly usage of the design: ≤900 MiB stored, ≤6 GB egress for ten full downloads,
a few hundred function invocations — all far inside the allowances above.

## 4. Accounts and configuration

* **Vercel** — personal Hobby account `ac4810199`, project `clipbridge` (`prj_ktb7VxzBf0wDJMYjgAdU0zcIgCtt`). No card.
* **Supabase** — project `nugouqwioymytxfkqquk`, reused (the organisation's 2-project limit was already reached, so
  ClipBridge lives in an isolated `cliphub` schema with `public.cliphub_*` views; no other project was modified).
* **Environment variables** (production + preview):

| Name | Secret | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | no | PostgREST + Storage base URL |
| `NEXT_PUBLIC_SUPABASE_URL` | no | same, for signed PUTs from the browser |
| `SUPABASE_SERVICE_ROLE_KEY` | **yes** | server-side PostgREST/Storage admin |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | no | attached to signed PUTs; grants no access by itself |
| `CLIPBRIDGE_SECRET` | **yes** | HMAC key for download grants |
| `CLIPBRIDGE_CLEANUP_SECRET` | **yes** | authorises `/api/cleanup` and `/api/admin/selftest` |
| `CRON_SECRET` | **yes** | must equal `CLIPBRIDGE_CLEANUP_SECRET`; Vercel cron sends it automatically |
| `CLIPBRIDGE_APP_URL` | no | canonical origin used in metadata |

Secrets are never sent to the browser, never placed in URLs, and never committed (`.env.local` is git-ignored;
`.env.example` documents the names only).

## 5. Tests

### Passed

| Suite | Result |
| --- | --- |
| Unit tests (`npm test`) | **32 / 32 pass**, 0 fail (~0.9 s) |
| TypeScript (`tsc --noEmit`) | clean |
| Production build | clean, 23 routes, Turbopack |
| `/api/health` | 200 — DB ok, storage ok, bucket present, capacity row intact |
| Self-test `storage` | 200 — 7/7: sign → direct PUT → exact size → signed GET → **SHA-256 equal** → range 206 → delete → gone |
| Self-test `lifecycle` | 200 — 10/10: create → reserve → upload → finalize → unlock → manifest → confirm → delete → capacity restored |
| Self-test `guards` | 200 — 7/7: no-token delete, cross-transfer confirm, cross-transfer manifest, tampered grant, unknown transfer, 25 wrong passwords → 429, upload URLs without token |
| Self-test `concurrency` | 200 — 3/3: two just-over-half reservations race → exactly one wins, other `507`, ledger restored |
| Self-test `capacity` | 200 — 4/4: fill to ~2 MB free, over-ceiling `507`, single file > 600 MiB `413`, release |
| Self-test `mismatch` | 200 — 4/4: truncated segment → finalize `409 size_mismatch`, transfer stays `uploading`, resume with a re-signed URL succeeds |
| Self-test `expiry` | 200 — 6/6: 410 on expired unlock, sweep claims + purges, objects gone, capacity recycled, metadata `deleted` |
| Scheduler | `pg_cron` job `clipbridge-cleanup` ran at 13:30:00 UTC → `/api/cleanup` `200 {ok:true, claimed:0, purged:[], failed:0}`; Vercel cron `0 4 * * *` registered as the daily backup |

### Failed and fixed during the work

| Failure | Cause | Resolution |
| --- | --- | --- |
| `mismatch` returned 500 | Real bug: Supabase refuses to sign an upload URL for an object path that already exists, so resuming a segment whose PUT had landed could not be retried | Sign upload URLs with `upsert` (`fa76049`) |
| `guards` timed out (60 s) | Harness budget too small; the brute-force loop makes ~150 sequential DB round trips | Function budget raised to 300 s, the two limiter checks parallelised, functions moved to `bom1` next to the DB → 6 s |
| `expiry` capacity assertion failed | Test assertion was wrong (it disallowed the sweep also reclaiming older leftovers) | Assertion replaced with the true invariant: nothing lost, nothing left reserved |
| Two transient `HTTP2 framing layer` errors from `pg_net` | Provider-side network flake on the callback, not the app | Same request re-sent; passed |

### Not yet performed

**Physical-device end-to-end testing.** No iPhone or Android phone is reachable from this environment, so the
following are *unverified* and are listed as a 12-step manual checklist in `docs/TESTING.md`: real MOV/HEVC upload from
iOS Photos, Android Chrome download, a near-600 MB transfer, simultaneous uploads, checksum comparison on a device,
interrupted download resume, expired-link behaviour on a phone, and wrong-password UX.

## 6. Limitations (honest list)

1. **900 MB live ceiling / 600 MB per transfer** by policy — a safety margin under the 1 GB provider allowance.
   Space is reusable (confirming returns it immediately), but one transfer can never fill the whole ledger.
2. **12-hour retention**, non-configurable by design.
3. **No upload resume across a page reload** (in-tab resume works after a failed segment). iOS will not let a web app
   re-read a Photos item without a fresh user pick.
4. **Single recipient flow**: the link works until expiry or explicit deletion; there is no per-download limit.
5. **Free project pauses after 7 days of inactivity** — the runbook covers the one-minute unwrap.
6. **Cold starts** of ~1 s after idle (Vercel functions in `bom1`).
7. **Cloudflare R2, if ever wanted**, would require adding a payment method — deliberately not done.

## 7. Zero-cost confirmation

* No storage, compute, database, CDN, API or upload service was purchased, subscribed to, or upgraded.
* No payment method was added anywhere; the Vercel account is Hobby (no card) and the Supabase organisation is Free
  (no card), so no automatic billing upgrade is even possible.
* No paid-tier-only feature is used: no R2, no Workers, no D1, no transcoder, no analytics, no third-party upload
  service.
* Total running cost of this deployment: **$0.00**.

## 8. Where to look

| Document | Contents |
| --- | --- |
| `README.md` | product overview, stack, how bytes survive, API map, local dev |
| `docs/ARCHITECTURE.md` | flows, data model, failure handling, security posture |
| `docs/FREE_TIER.md` | verified quotas, billing requirements, R2 rejection rationale, exhaustion policy |
| `docs/TESTING.md` | unit + end-to-end matrix, device checklist |
| `docs/DEPLOYMENT.md` | deployment steps, scheduler SQL, operations runbook |
