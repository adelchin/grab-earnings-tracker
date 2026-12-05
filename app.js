"use strict";

const STORAGE_KEY = "grab-earnings-tracker.entries.v1";
const TARGET_KEY = "grab-earnings-tracker.daily-target.v1";
const DEFAULT_TARGET = 333;
const CSV_COLUMNS = [
  "date",
  "gross_earnings_RM",
  "hours_driven",
  "petrol_cost_RM",
  "car_rental_RM",
  "other_expenses_RM",
  "net_earnings_RM",
  "net_earnings_per_hour_RM"
];

const entryForm = document.querySelector("#entry-form");
const targetForm = document.querySelector("#target-form");
const historyList = document.querySelector("#history-list");
const appMessage = document.querySelector("#app-message");
const entryError = document.querySelector("#entry-error");
const targetMessage = document.querySelector("#target-message");
const targetInput = document.querySelector("#daily-target");
const exportButton = document.querySelector("#export-csv");
const importButton = document.querySelector("#import-csv");
const importFileInput = document.querySelector("#import-file");
const importBackupNote = document.querySelector(".import-backup-note");
const importPreview = document.querySelector("#import-preview");
const importPreviewSummary = document.querySelector("#import-preview-summary");
const importError = document.querySelector("#import-error");
const importRecordsList = document.querySelector("#import-records");
const confirmImportButton = document.querySelector("#confirm-import");
const entryFormControls = entryForm.querySelectorAll("input, button");

const moneyFormatter = new Intl.NumberFormat("en-MY", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

function formatMoney(value) {
  return `RM${moneyFormatter.format(value)}`;
}

function calculateEarnings(entry) {
  const net = entry.gross - entry.petrol - entry.rental - entry.other;
  return {
    net,
    netPerHour: entry.hours > 0 ? net / entry.hours : null
  };
}

function parseCsvRows(text) {
  const csv = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;

  function finishRow() {
    row.push(field);
    rows.push(row);
    row = [];
    field = "";
    afterQuote = false;
  }

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (inQuotes) {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (afterQuote) {
      if (character === ",") {
        row.push(field);
        field = "";
        afterQuote = false;
      } else if (character === "\r" || character === "\n") {
        if (character === "\r" && csv[index + 1] === "\n") index += 1;
        finishRow();
      } else {
        throw new Error(`Unexpected character after a quoted value at character ${index + 1}.`);
      }
      continue;
    }

    if (character === '"') {
      if (field.length !== 0) {
        throw new Error(`Unexpected quote at character ${index + 1}.`);
      }
      inQuotes = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
      finishRow();
    } else {
      field += character;
    }
  }

  if (inQuotes) throw new Error("The CSV ends inside a quoted value.");
  if (afterQuote || field.length > 0 || row.length > 0) finishRow();
  return rows;
}

function parseCsvNumber(value, label, allowNegative) {
  const normalized = value.trim();
  const pattern = allowNegative ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/;
  if (!pattern.test(normalized)) {
    throw new Error(`${label} must be a number with no more than two decimal places.`);
  }

  const number = Number(normalized);
  if (!Number.isFinite(number) || (!allowNegative && number < 0)) {
    throw new Error(`${label} must be a finite number of zero or more.`);
  }
  return number;
}

function parseCsvEntries(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2 || rows[0].length !== CSV_COLUMNS.length
    || !CSV_COLUMNS.every((column, index) => rows[0][index] === column)) {
    throw new Error("CSV headers do not match an exported earnings file.");
  }

  return rows.slice(1).map((row, index) => {
    const rowNumber = index + 2;
    if (row.length !== CSV_COLUMNS.length) {
      throw new Error(`CSV row ${rowNumber} must contain exactly ${CSV_COLUMNS.length} columns.`);
    }

    const date = row[0].trim();
    if (!isValidDateString(date)) {
      throw new Error(`CSV row ${rowNumber} has an invalid date.`);
    }

    const entry = {
      id: newEntryId(),
      date,
      gross: parseCsvNumber(row[1], `Gross earnings on row ${rowNumber}`, false),
      hours: parseCsvNumber(row[2], `Hours driven on row ${rowNumber}`, false),
      petrol: parseCsvNumber(row[3], `Petrol cost on row ${rowNumber}`, false),
      rental: parseCsvNumber(row[4], `Car rental cost on row ${rowNumber}`, false),
      other: parseCsvNumber(row[5], `Other expenses on row ${rowNumber}`, false)
    };
    const { net, netPerHour } = calculateEarnings(entry);
    if (!Number.isFinite(net)) {
      throw new Error(`Calculated net earnings on row ${rowNumber} are outside the supported range.`);
    }

    const importedNet = parseCsvNumber(row[6], `Net earnings on row ${rowNumber}`, true);
    if (importedNet !== Number(net.toFixed(2))) {
      throw new Error(`Net earnings on row ${rowNumber} do not match its input values.`);
    }

    const importedRateText = row[7].trim();
    if (netPerHour === null) {
      if (importedRateText !== "") {
        throw new Error(`Net earnings per hour on row ${rowNumber} must be blank when hours are zero.`);
      }
    } else {
      if (!Number.isFinite(netPerHour)) {
        throw new Error(`Calculated net earnings per hour on row ${rowNumber} are outside the supported range.`);
      }
      const importedRate = parseCsvNumber(importedRateText, `Net earnings per hour on row ${rowNumber}`, true);
      if (importedRate !== Number(netPerHour.toFixed(2))) {
        throw new Error(`Net earnings per hour on row ${rowNumber} do not match its input values.`);
      }
    }

    return entry;
  });
}

function isValidDateString(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
}

function isValidEntry(entry) {
  return entry !== null
    && typeof entry.id === "string"
    && isValidDateString(entry.date)
    && ["gross", "hours", "petrol", "rental", "other"].every((key) =>
      Number.isFinite(entry[key]) && entry[key] >= 0
    );
}

function loadEntries() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === null) return [];

  const parsed = JSON.parse(stored);
  if (!Array.isArray(parsed) || !parsed.every(isValidEntry)) {
    throw new Error("Saved entries have an unexpected format.");
  }
  return parsed;
}

function saveEntries(entries) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
}

function loadTarget() {
  const stored = localStorage.getItem(TARGET_KEY);
  if (stored === null) return DEFAULT_TARGET;

  const value = Number(stored);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("The saved daily target is invalid.");
  }
  return value;
}

function saveTarget(value) {
  localStorage.setItem(TARGET_KEY, String(value));
}

function setAppMessage(message) {
  appMessage.textContent = message;
}

function entryValuesFromForm() {
  const data = new FormData(entryForm);
  return {
    id: data.get("id"),
    date: data.get("date"),
    gross: Number(data.get("gross")),
    hours: Number(data.get("hours")),
    petrol: Number(data.get("petrol")),
    rental: Number(data.get("rental")),
    other: Number(data.get("other"))
  };
}

function validateEntry(entry) {
  if (!isValidDateString(entry.date)) {
    return "Choose a valid date.";
  }

  for (const [key, label] of [
    ["gross", "Gross earnings"],
    ["hours", "Hours driven"],
    ["petrol", "Petrol cost"],
    ["rental", "Car rental"],
    ["other", "Other expenses"]
  ]) {
    const input = entryForm.elements[key];
    if (!input.value.trim() || !Number.isFinite(entry[key]) || entry[key] < 0 || !input.checkValidity()) {
      return `${label} must be a valid number of zero or more.`;
    }
  }
  return "";
}

function newEntryId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Intl.DateTimeFormat("en-MY", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric"
  }).format(new Date(year, month - 1, day));
}

function periodBounds(now, period) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let end;

  if (period === "week") {
    const daysSinceMonday = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - daysSinceMonday);
    end = new Date(start);
    end.setDate(start.getDate() + 7);
  } else {
    start.setDate(1);
    end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  }

  return {
    start: localDateString(start),
    end: localDateString(end)
  };
}

function localDateString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function summarizeEntries(entries) {
  const summary = entries.reduce((result, entry) => {
    result.net += calculateEarnings(entry).net;
    result.hours += entry.hours;
    result.days += 1;
    return result;
  }, { net: 0, hours: 0, days: 0 });
  summary.netPerHour = summary.hours > 0 ? summary.net / summary.hours : null;
  return summary;
}

function renderSummary(entries, period, netElement, detailElement, rateElement) {
  const bounds = periodBounds(new Date(), period);
  const currentEntries = entries.filter((entry) =>
    entry.date >= bounds.start && entry.date < bounds.end
  );
  const summary = summarizeEntries(currentEntries);

  netElement.textContent = formatMoney(summary.net);
  detailElement.textContent = `${summary.hours.toLocaleString("en-MY")} driving ${summary.hours === 1 ? "hour" : "hours"} · ${summary.days} ${summary.days === 1 ? "day" : "days"}`;
  rateElement.textContent = summary.netPerHour === null
    ? "Net/hour unavailable (0 hours)"
    : `${formatMoney(summary.netPerHour)} net/hour (weighted)`;
}

function createTextElement(tagName, className, text) {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}

function renderEntry(entry, target) {
  const { net, netPerHour } = calculateEarnings(entry);
  const card = document.createElement("article");
  card.className = "history-entry";

  const main = document.createElement("div");
  main.className = "entry-main";
  main.append(
    createTextElement("p", "entry-date", formatDate(entry.date)),
    createTextElement("p", "entry-net", formatMoney(net)),
    createTextElement(
      "p",
      "entry-meta",
      `${entry.hours.toLocaleString("en-MY")} hrs · ${netPerHour === null ? "Net/hour unavailable (0 hours)" : `${formatMoney(netPerHour)}/hr`}`
    )
  );

  const status = createTextElement(
    "span",
    `entry-status ${net >= target ? "on-target" : "below-target"}`,
    net >= target ? "Target met" : `${formatMoney(Math.max(0, target - net))} to target`
  );

  const actions = document.createElement("div");
  actions.className = "entry-actions";
  const editButton = createTextElement("button", "text-button", "Edit");
  editButton.type = "button";
  editButton.addEventListener("click", () => beginEdit(entry));

  const deleteButton = createTextElement("button", "text-button delete", "Delete");
  deleteButton.type = "button";
  deleteButton.addEventListener("click", () => deleteEntry(entry.id));

  actions.append(editButton, deleteButton);
  card.append(main, status, actions);
  return card;
}

let entries = [];
let target = DEFAULT_TARGET;
let storageRecoveryRequired = false;
let pendingImport = null;

function render() {
  renderSummary(
    entries,
    "week",
    document.querySelector("#week-net"),
    document.querySelector("#week-detail"),
    document.querySelector("#week-rate")
  );
  renderSummary(
    entries,
    "month",
    document.querySelector("#month-net"),
    document.querySelector("#month-detail"),
    document.querySelector("#month-rate")
  );
  targetInput.value = target.toFixed(2);
  historyList.replaceChildren();
  exportButton.disabled = entries.length === 0;

  const sortedEntries = [...entries].sort((a, b) =>
    b.date.localeCompare(a.date) || b.id.localeCompare(a.id)
  );
  document.querySelector("#entry-count").textContent = storageRecoveryRequired
    ? "Unavailable"
    : `${sortedEntries.length} ${sortedEntries.length === 1 ? "entry" : "entries"}`;

  if (sortedEntries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.append(
      createTextElement(
        "strong",
        "",
        storageRecoveryRequired ? "Saved entries need recovery" : "No entries yet"
      ),
      createTextElement(
        "p",
        "",
        storageRecoveryRequired
          ? "Import a valid CSV backup to restore records. Editing is disabled to protect saved data."
          : "Add your first day of driving to see your earnings here."
      )
    );
    historyList.append(empty);
    return;
  }

  historyList.append(...sortedEntries.map((entry) => renderEntry(entry, target)));
}

function beginEdit(entry) {
  entryForm.elements.id.value = entry.id;
  entryForm.elements.date.value = entry.date;
  entryForm.elements.gross.value = String(entry.gross);
  entryForm.elements.hours.value = String(entry.hours);
  entryForm.elements.petrol.value = String(entry.petrol);
  entryForm.elements.rental.value = String(entry.rental);
  entryForm.elements.other.value = String(entry.other);
  document.querySelector("#entry-heading").textContent = "Edit entry";
  document.querySelector("#submit-entry").textContent = "Update entry";
  document.querySelector("#cancel-edit").hidden = false;
  entryError.textContent = "";
  entryForm.elements.date.focus();
}

function resetEntryForm() {
  entryForm.reset();
  entryForm.elements.id.value = "";
  document.querySelector("#entry-heading").textContent = "Add an entry";
  document.querySelector("#submit-entry").textContent = "Save entry";
  document.querySelector("#cancel-edit").hidden = true;
  entryError.textContent = "";
}

function deleteEntry(id) {
  const entry = entries.find((item) => item.id === id);
  if (!entry || !window.confirm(`Delete the entry for ${formatDate(entry.date)}?`)) return;

  const updatedEntries = entries.filter((item) => item.id !== id);
  try {
    saveEntries(updatedEntries);
    entries = updatedEntries;
    if (entryForm.elements.id.value === id) resetEntryForm();
    render();
    setAppMessage("Entry deleted.");
  } catch (error) {
    setAppMessage(`Could not save your change: ${error.message}`);
  }
}

entryForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (storageRecoveryRequired) {
    setAppMessage("Restore a valid CSV backup before editing saved entries.");
    return;
  }

  const entry = entryValuesFromForm();
  const validationMessage = validateEntry(entry);
  if (validationMessage) {
    entryError.textContent = validationMessage;
    return;
  }

  const duplicateDate = entries.some((item) => item.date === entry.date && item.id !== entry.id);
  if (duplicateDate) {
    entryError.textContent = "An entry for this date already exists. Edit that entry instead.";
    return;
  }

  const updatedEntries = entry.id
    ? entries.map((item) => item.id === entry.id ? entry : item)
    : [...entries, { ...entry, id: newEntryId() }];

  try {
    saveEntries(updatedEntries);
    entries = updatedEntries;
    resetEntryForm();
    render();
    setAppMessage("Entry saved.");
  } catch (error) {
    setAppMessage(`Could not save your entry: ${error.message}`);
  }
});

document.querySelector("#cancel-edit").addEventListener("click", resetEntryForm);

function csvCell(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function exportEntries() {
  if (entries.length === 0) return;

  const rows = [...entries]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => {
      const { net, netPerHour } = calculateEarnings(entry);
      return [
        entry.date,
        entry.gross,
        entry.hours,
        entry.petrol,
        entry.rental,
        entry.other,
        net.toFixed(2),
        netPerHour === null ? "" : netPerHour.toFixed(2)
      ].map(csvCell).join(",");
    });
  const csv = `\uFEFF${[CSV_COLUMNS.map(csvCell).join(","), ...rows].join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `grab-earnings-${localDateString(new Date())}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  setAppMessage("CSV export downloaded.");
}

exportButton.addEventListener("click", exportEntries);

function findImportDateConflicts(importedEntries) {
  const existingDates = new Set(
    storageRecoveryRequired ? [] : entries.map((entry) => entry.date)
  );
  const seenDates = new Set();
  const conflicts = new Set();

  importedEntries.forEach((entry) => {
    if (seenDates.has(entry.date) || existingDates.has(entry.date)) {
      conflicts.add(entry.date);
    }
    seenDates.add(entry.date);
  });
  return [...conflicts].sort();
}

function formatImportConflictMessage(conflicts) {
  const dates = conflicts.slice(0, 5).map(formatDate).join(", ");
  const remainder = conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : "";
  return `Duplicate dates found: ${dates}${remainder}. Nothing will be imported.`;
}

function rejectImportIfDateConflicts(importedEntries) {
  const conflicts = findImportDateConflicts(importedEntries);
  if (conflicts.length === 0) return false;

  importError.textContent =
    `The entries changed after preview. ${formatImportConflictMessage(conflicts)} Existing records were not changed.`;
  importPreviewSummary.textContent = "Choose another CSV or cancel this preview.";
  confirmImportButton.disabled = true;
  pendingImport = null;
  return true;
}

function renderImportPreview(importedEntries, conflicts) {
  importRecordsList.replaceChildren();
  importedEntries.forEach((entry) => {
    const net = calculateEarnings(entry).net;
    const row = document.createElement("li");
    row.append(
      createTextElement("span", "", formatDate(entry.date)),
      createTextElement("span", "", `${formatMoney(net)} · ${entry.hours} hrs`)
    );
    importRecordsList.append(row);
  });

  importPreviewSummary.textContent = storageRecoveryRequired
    ? `${importedEntries.length} valid records. Confirming will replace unreadable saved records with this CSV.`
    : `${importedEntries.length} valid records will be added to your existing entries.`;
  importError.textContent = conflicts.length > 0 ? formatImportConflictMessage(conflicts) : "";
  confirmImportButton.disabled = importedEntries.length === 0 || conflicts.length > 0;
  pendingImport = importedEntries.length > 0 && conflicts.length === 0 ? importedEntries : null;
}

importButton.addEventListener("click", () => importFileInput.click());

importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files[0];
  importFileInput.value = "";
  if (!file) return;

  pendingImport = null;
  confirmImportButton.disabled = true;
  importPreview.hidden = false;
  importRecordsList.replaceChildren();
  importError.textContent = "";
  importPreviewSummary.textContent = `Reading ${file.name}…`;

  try {
    const importedEntries = parseCsvEntries(await file.text());
    const conflicts = findImportDateConflicts(importedEntries);
    renderImportPreview(importedEntries, conflicts);
  } catch (error) {
    importPreviewSummary.textContent = "The file could not be imported. No saved records were changed.";
    importError.textContent = error.message;
  }
});

document.querySelector("#cancel-import").addEventListener("click", () => {
  pendingImport = null;
  confirmImportButton.disabled = true;
  importPreview.hidden = true;
  importRecordsList.replaceChildren();
  importError.textContent = "";
  importPreviewSummary.textContent = "";
  importButton.focus();
});

confirmImportButton.addEventListener("click", () => {
  if (!pendingImport || importError.textContent) return;

  const isRecovery = storageRecoveryRequired;
  const importedEntries = pendingImport;
  if (rejectImportIfDateConflicts(importedEntries)) return;

  if (isRecovery && !window.confirm(
    `Restore ${importedEntries.length} record${importedEntries.length === 1 ? "" : "s"}? The saved records cannot be read and will be replaced. This backup may not contain your most recent records. Continue?`
  )) {
    return;
  }

  if (rejectImportIfDateConflicts(importedEntries)) return;

  const updatedEntries = isRecovery ? importedEntries : [...entries, ...importedEntries];
  try {
    saveEntries(updatedEntries);
  } catch (error) {
    importError.textContent = `Import failed. Existing saved records were preserved: ${error.message}`;
    return;
  }

  entries = updatedEntries;
  storageRecoveryRequired = false;
  entryFormControls.forEach((control) => { control.disabled = false; });
  resetEntryForm();
  pendingImport = null;
  importPreview.hidden = true;
  render();
  setAppMessage(`${importedEntries.length} records ${isRecovery ? "restored" : "imported"}.`);
  importButton.focus();
});

targetForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const nextTarget = Number(targetInput.value);
  if (!Number.isFinite(nextTarget) || nextTarget < 0) {
    targetMessage.textContent = "Enter a valid target of zero or more.";
    return;
  }

  try {
    saveTarget(nextTarget);
    target = nextTarget;
    targetMessage.textContent = "Target saved.";
    render();
    setAppMessage("");
  } catch (error) {
    targetMessage.textContent = `Could not save target: ${error.message}`;
  }
});

function initialize() {
  try {
    entries = loadEntries();
  } catch (error) {
    entries = [];
    storageRecoveryRequired = true;
    entryFormControls.forEach((control) => { control.disabled = true; });
    importBackupNote.textContent =
      "Saved entries cannot be read. Import a valid CSV backup to recover; confirming the restore replaces unreadable records.";
    setAppMessage(`Could not load saved earnings: ${error.message}`);
  }

  try {
    target = loadTarget();
  } catch (error) {
    target = DEFAULT_TARGET;
    targetMessage.textContent = `Could not load saved target: ${error.message}. The default RM333 target is in use.`;
  }

  render();
}

initialize();
