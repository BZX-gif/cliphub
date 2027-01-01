# Free-tier verification

Verified **2026-12-16** against the providers' own documentation and pricing pages. Numbers change; re-verify before
assuming them.

## Decision summary

| Service | Role | Plan used | Card / billing required? | Verdict |
| --- | --- | --- | --- | --- |
| Vercel | Hosting + serverless API | Hobby (free) | **No** | Used |
| Supabase Postgres | Metadata + capacity ledger + rate limiting | Free | **No** | Used |
| Supabase Storage | Private object storage | Free (1 GB, 50 MB/object) | **No** | Used |
| Supabase `pg_cron` + `pg_net` | Cleanup scheduler | Free | **No** | Used |
| Cloudflare R2 | (proposed object storage) | Free tier (10 GB) | **Yes — payment method required to enable R2 at all** | **Not used** |
| Cloudflare Workers / D1 / Pages | (proposed compute/db/host) | Free tier | No | Not used (no credentials available in this environment; Vercel + Supabase already satisfy the zero-cost goal) |

### Why not Cloudflare R2

R2's free allowance is generous (10 GB-month storage, 1 M Class A writes, 10 M Class B reads, zero egress) and it
never expires — but enabling R2 requires completing a checkout with a **credit card, PayPal or wallet**, even if usage
stays at zero. Cloudflare also does not provide a hard spend cap; budget alerts only warn. That is exactly the
"payment method on file + possibility of unexpected charges" the brief forbids, so ClipBridge uses Supabase Storage,
which needs no card. Source: <https://developers.cloudflare.com/r2/get-started> and
<https://developers.cloudflare.com/billing/get-started/create-billing-profile/>.

## Verified allowances

### Vercel Hobby — $0, no card

| Resource | Hobby allowance | Source |
| --- | --- | --- |
| Fast data transfer | 100 GB / month | vercel.com/docs/plans/hobby |
| Fast origin transfer | 10 GB / month | vercel.com/docs/plans/hobby |
| Function invocations | 1,000,000 / month | vercel.com/docs/plans/hobby |
| Active CPU | 4 CPU-hours / month | vercel.com/docs/plans/hobby |
| Provisioned memory | 360 GB-hours / month | vercel.com/docs/plans/hobby |
| Function max duration | 300 s (Fluid) | vercel.com/docs/plans/hobby |
| Cron jobs | 100 per project, **once per day** on Hobby | vercel.com/docs/cron-jobs/usage-and-pricing |
| Function region | one region, `bom1` chosen via `vercel.json` | vercel.com/docs |
| Commercial use | **not permitted** on Hobby | vercel.com/docs/plans/hobby |

Overages cannot be bought on Hobby: when a limit is hit the feature is paused (usually for the rest of the 30-day
window) rather than billed. There is no payment method on this account's Hobby plan, so no charge is possible.

### Supabase Free — $0, no card

| Resource | Free allowance |
| --- | --- |
| Active projects | 2 per organisation (this app shares an existing project through an isolated schema) |
| Database | 500 MB |
| File storage | **1 GB** total |
| Max file size | **50 MB per object** (`Global file size limit`, not raisable on Free) |
| Egress | 5 GB uncached + 5 GB cached / month |
| Edge functions | 500,000 invocations / month |
| Pausing | Projects pause after **7 days of inactivity** |
| Overage | Free plan cannot buy more; a grace period is followed by restrictions |

Source: <https://supabase.com/pricing>, <https://supabase.com/docs/guides/storage/uploads/file-limits>.

## How the 900 MB ceiling relates to those allowances

| Number | Value | Owner |
| --- | --- | --- |
| Application ceiling | 900 MiB (943,718,400 B) | our policy, enforced in Postgres |
| Largest single upload | 600 MiB (629,145,600 B) | our policy, enforced in the API |
| Provider storage allowance | 1 GB (1 GiB) | Supabase Free |
| Per-object cap | 50 MB | Supabase Free → we store 32 MiB segments |

The 900 MiB ceiling leaves ~100 MiB of headroom so that objects orphaned by a failed sweep, or an in-flight upload
during an eviction, still cannot push the account over 1 GB. The app also refuses new uploads when the ledger has no
room (`uploadsEnabled: false` on `/api/status`).

### Why not 1 GB exactly

Supabase reports storage as *size on disk*, which for many small objects exceeds the summed byte lengths. A ledger
that promises the full 1 GB could therefore overshoot the allowance and stall every upload until the next month.
100 MiB of headroom absorbs that overhead for a normal transfer (≤ 19 objects of 32 MiB).

The 600 MiB per-upload cap keeps a second safety margin: one transfer can never fill the whole ledger, so a second
file set can always be created while the first is still waiting to be confirmed. With the 1.5x worst-case overhead
assumption, one full 600 MiB upload is accounted as ≤ 900 MiB — still under 1 GB.

### How the quota is actually measured (GB-hours)

Since 2026 Supabase meters Storage as **GB-Hours averaged across the billing cycle**: the Free plan includes
**744 GB-Hrs**, i.e. an average of 1 GB stored continuously for a month
(<https://supabase.com/docs/guides/platform/manage-your-usage/storage-size>). That maths is very friendly to a
short-lived-transfer design:

| Scenario | GB-Hrs used | Share of the 744 GB-Hr monthly quota |
| --- | --- | --- |
| 900 MiB live for one hour | 0.88 | 0.12 % |
| 900 MiB live for a full week | 147 | 20 % |
| 900 MiB live **24/7 for the whole month** (worst conceivable case) | 654 | 88 % |

So even if the ledger were pinned at the 900 MiB ceiling for an entire month, the account stays inside the free
quota. Real usage — a handoff that lasts minutes and is deleted on confirmation — is two or three orders of
magnitude below that.

### What happens if a quota is ever crossed

Free plan = **no card on file, and no overage to buy**. Supabase emails the billing address, opens a one-off grace
period, and only if usage stays over the line do API calls return `402` until the next billing cycle
(<https://supabase.com/docs/guides/platform/billing-faq>). Nothing is deleted and nothing is charged. The app
degrades honestly: `/api/status` flips `uploadsEnabled` to `false`, uploads get `507`/`503`, existing links keep
working after the restriction lifts.

### The real binding limit is egress, not storage

| Item | Free allowance | A full 600 MB transfer |
| --- | --- | --- |
| Uncached egress | 5 GB / month | ~0.6 GB for the first download of each file |
| Cached egress (Storage CDN) | 5 GB / month | repeat downloads of the same object |

Practical guidance: **≈8 first-time full-size (600 MB) downloads per month** stay inside the uncached 5 GB. Smaller
clips (the normal case — a phone video is 50–250 MB) mean 20–100 transfers a month. If you ever see the "egress"
warning, keep clips smaller for the rest of the cycle instead of upgrading.

### Why 900 MB is effectively unlimited for personal use

The ceiling applies to **live** storage, not to bytes sent per day. Space returns to the ledger as soon as the
recipient taps "I have them — delete now", or automatically 12 h later. So a day of use looks like: send 600 MB →
receiver confirms → send another 600 MB → … with the ledger hovering near zero in between. The ceiling is what you
need for *one* transfer in flight, which is exactly what a phone-to-phone handoff is.

## Usage assumptions (worst case per month)

| Dimension | Assumption | Headroom |
| --- | --- | --- |
| Storage | ≤ 900 MiB live at any time | ~88 % of the 1 GB allowance, 100 MiB held back |
| Egress | ~8 complete 600 MB first-time downloads/month = 4.8 GB | inside the 5 GB uncached quota; repeat downloads are served from the 5 GB cached quota |
| DB rows | ~19 chunk rows per 600 MB transfer + 1 transfer + 1 file | negligible vs 500 MB |
| Function invocations | ~10 per transfer + metadata calls | ≪ 1 M |
| Active CPU | metadata only, no file bytes | ≪ 4 CPU-hours |
| Vercel transfer | HTML/JSON only (files bypass Vercel) | ≪ 100 GB |

**If the free tier is exhausted** the app degrades deliberately:

1. Capacity exhausted → `/api/status` reports `uploadsEnabled: false`, homepage shows "Offline/Paused", `POST
   /api/transfers` returns `507 capacity_exceeded` with the reason. Existing downloads keep working.
2. Supabase egress exhausted → provider starts returning errors; the API surfaces `502 storage_error`, downloads
   fail without deleting anything.
3. Vercel usage exceeded → Hobby pauses the feature; the site returns Vercel's own error page. Nothing is billed.
4. Supabase project paused (7 days idle) → `/api/health` fails, uploads are disabled, and the runbook explains the
   1-minute unpause.

## Enforcement of "no paid dependency"

* No service with a mandatory payment method is referenced anywhere in the code or config.
* No analytics, transcoding, video-CDN, AI or third-party upload service is used.
* The only npm dependencies are `next`, `react`, `react-dom` and TypeScript types.
* `docs/DEPLOYMENT.md` lists every account and environment variable involved; all are free-tier.
