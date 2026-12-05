# Grab Driver Earnings Tracker

A mobile-friendly, browser-only tracker for daily Grab driver earnings. It has no backend, framework, external API, or third-party service. Example data is not preloaded; entries come from the driver using the app.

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
- Save entries and the target in this browser's `localStorage`.

## Calculations

- **Net earnings** = gross earnings − petrol cost − car rental − other expenses.
- **Net earnings per hour** = net earnings ÷ hours driven, when hours driven is greater than zero.
- Weekly and monthly summaries total net earnings and driving hours across entries in the current calendar period. Weighted net/hour is period net earnings divided by period driving hours.
- CSV exports include the recorded inputs and calculated net/hour; net/hour is blank for records with zero driving hours.

All monetary amounts are displayed in Malaysian Ringgit (RM). Values must be zero or greater. Deleting an entry requires confirmation.

## Test plan

Use fictional values during manual testing.

1. **Calculations and summaries:** Add an entry with gross RM500, petrol RM50, rental RM100, other expenses RM17, and 10 hours. Check net RM333, RM33.30 net/hour, target met, and matching current-week and current-month totals (when using today's date).
2. **Weighted rate:** Add a second entry in the same week with net RM100 and 5 hours. Check the combined net is RM433, hours are 15, and weighted net/hour is RM28.87 (not the unweighted average of the two daily rates).
3. **Zero hours:** Save an entry with 0 hours. Confirm it saves and displays net/hour as unavailable without a division error.
4. **Validation:** Try submitting with a missing date, blank numeric value, negative number, or invalid date. Confirm the entry is rejected and an explanatory message is shown.
5. **Duplicate prevention:** Save one record for a date, then try saving another record for the same date. Confirm the second is rejected; edit the original to change its values.
6. **Editing:** Edit an entry and verify the history and summaries update. Try changing its date to one already used and confirm the edit is rejected.
7. **Deletion:** Choose Delete and dismiss the confirmation to keep the record; choose Delete again and confirm it to remove the record and update summaries.
8. **CSV export:** Export records and check the downloaded CSV includes the original inputs and calculated net/hour. Confirm the export button is disabled when there are no records.
9. **Persistence:** Save an entry and a different target, reload the page, and confirm both remain.

## Local storage limitations

- Data is stored only in this browser profile on this device and is not synced or shared between devices.
- Clearing site/browser data, uninstalling or resetting the browser, or some private-browsing sessions can remove the records. Browser storage can also be unavailable or full.
- `localStorage` is not encrypted and is not a substitute for a secure or durable backup. Use **Export CSV** regularly and store the downloaded file somewhere safe.
- Opening the app from a different browser or origin creates a separate storage area. Browser behavior for storage when opening local files can vary.
