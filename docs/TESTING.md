# Test report

Two layers of verification are run against the **live production deployment** and the real Supabase project.
Nothing here is simulated against a fake storage backend.

* **Unit layer** — pure logic compiled with `tsc` and run with `node --test` (`npm test`).
* **End-to-end layer** — `/api/admin/selftest?mode=…` executed on Vercel production, talking to the real private
  bucket and the real Postgres ledger. Each mode cleans up after itself and leaves the ledger at its baseline.

Reproduce with:

```bash
curl -s -X POST "https://clipbridge-seven.vercel.app/api/admin/selftest?mode=lifecycle" \
  -H "Authorization: Bearer $CLIPBRIDGE_CLEANUP_SECRET"
```

---

## 1. Unit tests — `npm test`

```
32 tests, 32 pass, 0 fail   (~0.9 s)
```

| Area | Cases |
| --- | --- |
| Capacity math | chunk planning contiguity/coverage/50 MB ceiling, `availableBytes` never negative, formatting |
| Filenames | traversal (`-..-etc-passwd`), NUL stripping, unicode/NFC, 180-char cap, extension preservation |
| Format acceptance | MOV, MP4, HEVC/H.265, no-MIME-but-video rejected, photos (JPEG/HEIC/PNG/WebP) accepted by `isAcceptableMedia`, non-media rejected, `normalizeMime` (video + image) |
| Passwords | minimum length, class requirements, scrypt hash/verify, per-transfer salting, Unicode normalisation |
| Grants | sign/verify round trip, expiry, tamper detection, wrong secret, version mismatch, constant-time compare |
| Randomness | token entropy/length, base64url alphabet |
| Hashing | SHA-256 of known vectors |
| Object paths | layout and sanitisation |
| Service worker (`public/download-sw.js` loaded in a `vm`) | `Range` parsing (null, malformed, `bytes=N-`, suffix, clamped, past end), resume across a 32 MB boundary, `Content-Disposition` ASCII fallback + RFC 5987, per-segment SHA-256, 400/5xx handling |

## 2. End-to-end against the real provider

All runs below are from **2026-12-16** against `https://clipbridge-seven.vercel.app` (Vercel Hobby, region `bom1`)
and the live Supabase project.

| # | Mode | What it proves | Result |
| --- | --- | --- | --- |
| 1 | `GET /api/health` | DB + storage reachable, bucket present, capacity row intact | **200** `{ok:true, configured:true, bucket:"clipbridge-files", maxBytes:943718400}` |
| 2 | `storage` | signed upload URL → direct browser-style PUT → exact size on the object → signed download → **SHA-256 equal** → range request `206` → delete → object gone | **200**, 7/7 steps |
| 3 | `lifecycle` | full transfer: create → reserve → upload → finalize (sizes verified) → unlock with password → manifest → recipient confirm → objects deleted → capacity back to baseline; cross-check that a second transfer is untouched; expired-link 410 | **200**, 10/10 steps |
| 4 | `guards` | owner delete without token rejected; **cross-transfer confirmation rejected**; cross-transfer manifest rejected; tampered grant rejected; unknown transfer rejected; 25 wrong passwords → `429`; upload URLs without owner token rejected | **200**, 7/7 steps, 6.2 s |
| 5 | `concurrency` | two reservations, each just over half the free space, race for the ceiling → exactly **one** wins (`507` for the other), winner released, ledger back to baseline | **200**, 3/3 steps (`winners:1, rejected:[507]`) |
| 6 | `capacity` | ledger filled in ≤600 MiB pieces to ~2 MB free; over-ceiling upload → `507`; single file > 600 MiB → `413 upload_too_large`; space released after abort | **200**, 4/4 steps (ledger filled → freed) |
| 7 | `mismatch` | truncated segment (100 B sent of 4096 B) → finalize `409` with `size_mismatch`, transfer stays `uploading`; signed upload URL **re-issued** for the existing segment; full payload resumes → finalize succeeds | **200**, 4/4 steps |
| 8 | `expiry` | expired transfer refuses unlock (`410`); scheduled sweep claims + purges it; objects gone from storage; capacity recycled to baseline; metadata `deleted` with `stored_bytes` 0 | **200**, 6/6 steps, 2.5 s (ledger back to `0 / 0 / 943718400`) |

> A couple of early runs failed for **test-harness** reasons, not product reasons, and were fixed rather than papered
> over: a 60 s function budget too small for the brute-force guard test (raised to 300 s and the two rate-limit checks
> were parallelised, cutting guards to ~6 s); an over-strict capacity assertion that did not allow the sweep to also
> reclaim older expired leftovers; and a genuine product bug it exposed — Supabase refuses to sign an upload URL for an
> object path that already exists, so resuming a segment whose PUT had succeeded now signs with `upsert` (commit
> `fa76049`).

## 3. Verified behaviours worth calling out

| Requirement | Evidence |
| --- | --- |
| Byte-for-byte fidelity | `storage` mode compares the SHA-256 of the bytes downloaded from storage against the SHA-256 of the bytes uploaded. No transformation exists in the code path (no encoder dependency at all). |
| 900 MB never exceeded | `concurrency` + `capacity` modes; enforced by a `CHECK` constraint in Postgres as a backstop |
| Reservation released on failure | `mismatch` (failed finalize keeps the transfer resumable, and the sweeper releases abandoned reservations after 45 min), `capacity` (abort releases) |
| Nothing deleted by starting a download | Download routes are read-only; deletion is only reachable through `confirm`, owner `DELETE`, or the sweeper |
| No cross-transfer deletion | `guards` mode |
| No public bucket | Bucket is private; every read goes through a 60-minute signed URL (unit-tested to never expose the service key) |
| Cleanup schedule | `pg_cron` job `clipbridge-cleanup` (`*/15 * * * *`) fired at 13:30:00 UTC and `/api/cleanup` answered `200 {ok:true, claimed:0, purged:[], failed:0, rateLimitsRemoved:1, eventsRemoved:1}`; Vercel cron `0 4 * * *` is registered as the daily backup |
| Honest capacity accounting | `cliphub_reconcile_capacity()` returns `0 / 0 / 943718400` after every test run |

## 4. Manual device checklist (must be done on real phones)

These are the checks that cannot be automated from this environment. They are listed in the order they should be run.

| # | Test | iPhone Safari (sender) | Android Chrome (receiver) |
| --- | --- | --- | --- |
| 1 | Upload a **MOV** (HEVC, 4K, HDR) from Photos | picker shows the file, size correct | — |
| 2 | Upload an **MP4** (H.264) | accepted | — |
| 3 | Upload **near 600 MB**; watch progress and free-space meter | meter drops by ~file size, no stall | — |
| 4 | Upload two files **simultaneously** | both progress bars advance | — |
| 5 | Open the link, type a **wrong password** | — | `401`, attempt counter visible |
| 6 | Unlock with the right password | — | file list with names + sizes, no digests |
| 7 | Download the original; compare checksums (`sha256sum`, macOS `shasum -a 256`) | — | hash matches the file on the iPhone |
| 8 | Confirm the download | transfer list refreshes | sender sees "deleted", space returned |
| 9 | Expired link | — | `/expired`, no file names leaked |
| 10 | Interrupted download (airplane mode mid-transfer) | — | error state, retry resumes from the last segment |
| 11 | Unauthorised access: strip/corrupt the grant in devtools | — | rejected, no manifest |
| 12 | Manual delete from the sender page | confirmation dialog, then deletion | link now expired |

Record the outcome of each row here as it is completed. **Status: not yet executed on physical devices** — everything
in sections 1–3 was executed against the live deployment.
