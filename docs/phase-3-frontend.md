# Phase 3: Authenticated V2 frontend

The V2 browser application is in `v2/public/` and consumes the existing Pages Functions API. V1 files remain unchanged. No framework, package, CSV workflow, or backend endpoint was added.

## Driver workflow

- The interface defaults to the current date in `Asia/Kuala_Lumpur`, regardless of the device timezone.
- Daily entry fields accept RM amounts and hours to two decimal places. The client converts them to integer sen and hundredths of an hour before calling the API.
- Petrol, rental, and other costs prefill from the latest earlier active entry. If there is no earlier record, the existing `/api/defaults` response is used on initial load; historical dates without a prior entry default to zero.
- New entries use `POST /api/entries`; edits use `PUT /api/entries/:date` with the server revision. The interface confirms a cloud save only after a successful response.
- In-progress form values are retained in browser `localStorage`, scoped to the opaque user ID returned by `/api/me`. A failed or unconfirmed write retains its body and idempotency key. The user manually retries it; writes are not sent automatically. The JWT is never stored in browser storage.
- History includes the driver's saved daily records and edit actions. The date is immutable while editing because the existing API updates by URL date.

Browser storage is local to the device and is not encrypted. It is only a draft/retry aid; the API is the source of truth for saved records.

## Observer and dashboard

Both roles can view daily, Monday-start weekly, and calendar-month totals for gross income, expenses (with petrol/rental/other breakdown), net income, hours, and net per hour. The existing `/api/entries` endpoint supplies daily records; `/api/summaries` supplies exact weighted weekly/monthly totals. The Observer receives no write controls, and backend role authorization remains authoritative.

The fixed RM333 target is shown as a progress bar. Daily views compare net with RM333. Weekly and monthly views compare cumulative net with RM333 per elapsed calendar day through the selected date. Each history day also shows whether its own net met RM333. Observers refresh automatically every minute while the page is visible and when it becomes visible again.

## Verification

From `v2/`, run:

```powershell
npm.cmd test
npm.cmd run test:frontend
```

`npm.cmd test` runs the Phase 2.5 Wrangler Pages/D1 integration suite. `npm.cmd run test:frontend` runs dependency-free Node tests for Malaysia business dates, period boundaries, amount conversion, target progress, aggregation, and user-scoped draft/retry persistence. The existing schema suite can be run from the repository root with:

```powershell
python -m unittest discover -s tests -p test_d1_schema.py -v
```

The browser app still requires a deployed Pages environment protected by Cloudflare Access for normal sign-in. These changes do not deploy, configure real identities, or create Cloudflare resources.
