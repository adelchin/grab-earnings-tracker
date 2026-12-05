# Grab Driver Earnings Tracker

A mobile-friendly, browser-only tracker for daily Grab driver earnings. It has no backend, framework, external API, or third-party service. Example data is not preloaded; entries come from the driver using the app.

## Cloud V2 database work

The approved V2 database and environment-isolation design is documented in [Phase 1: D1 schema and environments](docs/phase-1-database-and-environments.md). Phase 1 adds a versioned D1 migration and local integrity tests only; it does not deploy V2, create Cloudflare resources, or alter the V1 application.

Run the local schema tests with:

```powershell
python -m unittest discover -s tests -p test_d1_schema.py -v
```

The local Phase 2 API implementation and separate Cloudflare operator instructions are documented in [Secure REST API and identity](docs/phase-2-api-and-identity.md) and [Manual Cloudflare setup](docs/phase-2-cloudflare-setup.md). Phase 2 adds an isolated Pages Functions project under `v2/`; it does not change V1 or create cloud resources.

Run the API test harness by starting Python's built-in server:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Then open `http://127.0.0.1:8000/tests/phase2-api.html`. The test uses fictional identities, generated in-memory test keys, and a D1 test double. It does not connect to Cloudflare and is not a substitute for staging acceptance testing.

## Run it

Open `index.html` in a modern browser. No installation or build step is required.

## Features

- Record date, gross earnings, hours driven, petrol, car rental, and other expenses.
- Calculate net earnings and net earnings per hour. Net/hour is shown as unavailable when hours are zero.
- Compare net earnings with a configurable daily target, initially **RM333**.
- Prevent more than one record per date; edit an existing record to correct it.
- View current Monday-to-Sunday and calendar-month net totals, driving hours, and weighted net earnings per hour.
- Edit or delete saved entries.
- Export earnings records as a CSV backup.
- Import a previously exported CSV after reviewing its records. Normal imports add records and reject duplicate dates; when saved entries are unreadable, a confirmed restore replaces them.
- Save entries and the target in this browser's `localStorage`.

## Calculations

- **Net earnings** = gross earnings − petrol cost − car rental − other expenses.
- **Net earnings per hour** = net earnings ÷ hours driven, when hours driven is greater than zero.
- Weekly and monthly summaries total net earnings and driving hours across entries in the current calendar period. Weighted net/hour is period net earnings divided by period driving hours.
- CSV exports include the recorded inputs and calculated net/hour; net/hour is blank for records with zero driving hours.

All monetary amounts are displayed in Malaysian Ringgit (RM). Values must be zero or greater. Deleting an entry requires confirmation.
Import accepts the CSV structure produced by this app. It checks the headers, rows, dates, numeric values, and calculated columns before showing a preview. Existing date conflicts block the whole import. The app recommends exporting a backup before importing.

## Test plan

Use fictional values during manual testing.

1. **Calculations and summaries:** Add an entry with gross RM500, petrol RM50, rental RM100, other expenses RM17, and 10 hours. Check net RM333, RM33.30 net/hour, target met, and matching current-week and current-month totals (when using today's date).
2. **Weighted rate:** Add a second entry in the same week with net RM100 and 5 hours. Check the combined net is RM433, hours are 15, and weighted net/hour is RM28.87 (not the unweighted average of the two daily rates).
3. **Zero hours:** Save an entry with 0 hours. Confirm it saves and displays net/hour as unavailable without a division error.
4. **Validation:** Try submitting with a missing date, blank numeric value, negative number, or invalid date. Confirm the entry is rejected and an explanatory message is shown.
5. **Duplicate prevention:** Save one record for a date, then try saving another record for the same date. Confirm the second is rejected; edit the original to change its values.
6. **Editing:** Edit an entry and verify the history and summaries update. Try changing its date to one already used and confirm the edit is rejected.
7. **Deletion:** Choose Delete and dismiss the confirmation to keep the record; choose Delete again and confirm it to remove the record and update summaries.
8. **CSV export and restore:** Export one fictional record and check the downloaded CSV includes the original inputs and calculated net/hour. Delete that record, import the saved CSV, review the preview, and confirm it; check the record is restored. Confirm the export button is disabled when there are no records.
9. **Import validation and duplicates:** Try a wrong header, malformed row, invalid date, negative/over-precision amount, inconsistent calculated net, duplicate dates within the CSV, and a date already in the app. Confirm import is blocked and existing entries remain unchanged.
10. **Recovery:** In a disposable browser profile, save an exported CSV, corrupt the `grab-earnings-tracker.entries.v1` value in browser storage, then reload. Confirm entry editing is disabled, import a valid backup, review the replacement warning, and restore. Also try an invalid file and confirm the unreadable stored value is not replaced.
11. **Persistence:** Save an entry and a different target, reload the page, and confirm both remain. Confirm an imported record also remains after reload.
12. **Mobile preview:** At a phone-sized viewport, select a CSV and confirm the preview is readable and scrollable before import.
13. **Stale-preview regression:** Open a valid import preview, add an entry for one of its dates before confirming, then confirm. The import must be rejected, the conflict explained, and the newly saved record preserved.

### Run the stale-preview regression test

From the repository root, start Python's built-in static server with `python -m http.server 8000 --bind 127.0.0.1`, then open `http://127.0.0.1:8000/tests/import-stale-preview.html`. The test runs in the browser, displays PASS/FAIL, and restores the entries and target values that were present before it ran. Use a disposable browser profile if other tabs are using this local origin.

## Local storage limitations

- Data is stored only in this browser profile on this device and is not synced or shared between devices.
- Clearing site/browser data, uninstalling or resetting the browser, or some private-browsing sessions can remove the records. Browser storage can also be unavailable or full.
- `localStorage` is not encrypted and is not a substitute for a secure or durable backup. Use **Export CSV** regularly and store the downloaded file somewhere safe.
- Opening the app from a different browser or origin creates a separate storage area. Browser behavior for storage when opening local files can vary.
