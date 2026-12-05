import {
  createDraftStore,
  elapsedPeriodDays,
  malaysiaDate,
  parseHoursToHundredths,
  parseMoneyToSen,
  periodBounds,
  summarizeEntries,
  targetProgress,
} from "./earnings-data.mjs";

const DAILY_TARGET_SEN = 33300;
const moneyFormatter = new Intl.NumberFormat("en-MY", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const hourFormatter = new Intl.NumberFormat("en-MY", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const elements = {
  accessState: document.querySelector("#access-state"),
  accessHeading: document.querySelector("#access-heading"),
  accessMessage: document.querySelector("#access-message"),
  appMessage: document.querySelector("#app-message"),
  appShell: document.querySelector("#app-shell"),
  userRole: document.querySelector("#user-role"),
  dashboardDate: document.querySelector("#dashboard-date"),
  periodSelect: document.querySelector("#period-select"),
  periodCaption: document.querySelector("#period-caption"),
  gross: document.querySelector("#metric-gross"),
  expenses: document.querySelector("#metric-expenses"),
  expenseDetail: document.querySelector("#metric-expense-detail"),
  net: document.querySelector("#metric-net"),
  hours: document.querySelector("#metric-hours"),
  rate: document.querySelector("#metric-rate"),
  targetDetail: document.querySelector("#target-detail"),
  targetValue: document.querySelector("#target-progress-value"),
  targetBar: document.querySelector("#target-progress-bar"),
  lastUpdated: document.querySelector("#last-updated"),
  driverPanel: document.querySelector("#driver-panel"),
  entryForm: document.querySelector("#entry-form"),
  entryDate: document.querySelector("#entry-date"),
  entryHeading: document.querySelector("#entry-heading"),
  entryError: document.querySelector("#entry-error"),
  draftNote: document.querySelector("#draft-note"),
  submitEntry: document.querySelector("#submit-entry"),
  retrySave: document.querySelector("#retry-save"),
  cancelEdit: document.querySelector("#cancel-edit"),
  historyHeading: document.querySelector("#history-heading"),
  entryCount: document.querySelector("#entry-count"),
  historyList: document.querySelector("#history-list"),
};

const formInputs = ["gross", "hours", "petrol", "rental", "other"]
  .map((name) => elements.entryForm.elements[name]);

const state = {
  role: null,
  userId: null,
  entries: [],
  defaults: { petrol_sen: 0, rental_sen: 0, other_sen: 0 },
  dashboardDate: malaysiaDate(),
  period: "day",
  editing: null,
  pending: null,
  draftStore: null,
  draftDirty: false,
  draftWritable: true,
  saving: false,
  historyRequest: 0,
  dashboardRequest: 0,
  hasLoadedHistory: false,
};

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function formatMoney(sen) {
  return `RM${moneyFormatter.format(sen / 100)}`;
}

function formatDate(value) {
  const date = new Date(`${value}T12:00:00Z`);
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatHours(hundredths) {
  return `${hourFormatter.format(hundredths / 100)} ${hundredths === 100 ? "hour" : "hours"}`;
}

function formatSenInput(sen) {
  return (sen / 100).toFixed(2);
}

function setMessage(message, type = "") {
  elements.appMessage.textContent = message;
  elements.appMessage.className = `notice${type ? ` notice-${type}` : ""}`;
}

function setAccessMessage(heading, message) {
  elements.accessHeading.textContent = heading;
  elements.accessMessage.textContent = message;
  elements.accessState.hidden = false;
  elements.appShell.hidden = true;
}

async function requestApi(path, { method = "GET", body, idempotencyKey } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    throw new Error("Could not reach the earnings service. Check your connection and retry.");
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The earnings service returned an unreadable response. Retry the request.");
  }
  if (!response.ok) {
    throw new ApiError(
      response.status,
      payload?.error?.code || "request_failed",
      payload?.error?.message || `The request failed (${response.status}).`,
    );
  }
  return payload;
}

function getFormValues() {
  return {
    work_date: elements.entryDate.value,
    gross: elements.entryForm.elements.gross.value,
    hours: elements.entryForm.elements.hours.value,
    petrol: elements.entryForm.elements.petrol.value,
    rental: elements.entryForm.elements.rental.value,
    other: elements.entryForm.elements.other.value,
  };
}

function setFormValues(values) {
  elements.entryDate.value = values.work_date;
  for (const field of ["gross", "hours", "petrol", "rental", "other"]) {
    elements.entryForm.elements[field].value = values[field];
  }
}

function serializeDraft() {
  return {
    version: 1,
    form: getFormValues(),
    editing: state.editing,
    pending: state.pending,
  };
}

function persistDraft() {
  if (!state.draftStore || !state.draftWritable || !state.draftDirty) return;
  try {
    state.draftStore.save(serializeDraft());
    elements.draftNote.textContent = "Local draft saved on this device. It has not been synced yet.";
    elements.draftNote.className = "draft-note";
  } catch (error) {
    state.draftWritable = false;
    elements.draftNote.textContent = `Could not retain this draft locally: ${error.message}`;
    elements.draftNote.className = "draft-note draft-warning";
  }
}

function clearDraft() {
  state.draftDirty = false;
  state.pending = null;
  try {
    state.draftStore?.clear();
  } catch (error) {
    state.draftWritable = false;
    elements.draftNote.textContent = `Cloud save completed, but the local draft could not be cleared: ${error.message}`;
    elements.draftNote.className = "draft-note draft-warning";
    return;
  }
  elements.draftNote.textContent = "Unsaved drafts are kept in this browser on this device.";
  elements.draftNote.className = "draft-note";
}

function validateDraftRequest(pending) {
  if (!pending) return true;
  return pending.method === "POST"
    ? pending.path === "/api/entries"
    : pending.path === `/api/entries/${pending.body?.work_date}`;
}

function updatePendingControls() {
  const locked = Boolean(state.pending);
  for (const input of [elements.entryDate, ...formInputs]) input.disabled = locked;
  elements.submitEntry.hidden = locked;
  elements.retrySave.hidden = !locked;
  elements.cancelEdit.hidden = locked || !state.editing;
}

function beginEdit(entry) {
  if (state.pending) return;
  state.editing = { entry_id: entry.entry_id, revision: entry.revision };
  setFormValues({
    work_date: entry.work_date,
    gross: formatSenInput(entry.gross_sen),
    hours: formatSenInput(entry.hours_hundredths),
    petrol: formatSenInput(entry.petrol_sen),
    rental: formatSenInput(entry.rental_sen),
    other: formatSenInput(entry.other_sen),
  });
  state.draftDirty = true;
  elements.entryHeading.textContent = "Edit daily entry";
  elements.submitEntry.textContent = "Save changes";
  elements.entryDate.readOnly = true;
  elements.entryError.textContent = "";
  updatePendingControls();
  persistDraft();
  elements.entryDate.focus();
}

function resetForm({ clearStoredDraft = false } = {}) {
  elements.entryForm.reset();
  elements.entryDate.readOnly = false;
  elements.entryDate.value = malaysiaDate();
  state.editing = null;
  state.pending = null;
  state.draftDirty = false;
  elements.entryHeading.textContent = "Add an entry";
  elements.submitEntry.textContent = "Save to cloud";
  elements.entryError.textContent = "";
  elements.cancelEdit.hidden = true;
  updatePendingControls();
  prefillExpenses(elements.entryDate.value);
  if (clearStoredDraft) clearDraft();
}

function prefillExpenses(date) {
  const previous = state.entries
    .filter((entry) => entry.work_date < date)
    .sort((left, right) => right.work_date.localeCompare(left.work_date))[0];
  const expenses = previous || (state.hasLoadedHistory
    ? { petrol_sen: 0, rental_sen: 0, other_sen: 0 }
    : state.defaults);
  elements.entryForm.elements.petrol.value = formatSenInput(expenses.petrol_sen || 0);
  elements.entryForm.elements.rental.value = formatSenInput(expenses.rental_sen || 0);
  elements.entryForm.elements.other.value = formatSenInput(expenses.other_sen || 0);
}

function apiBodyFromForm() {
  const values = getFormValues();
  if (!elements.entryForm.reportValidity()) throw new Error("Complete all fields before saving.");
  const body = {
    work_date: values.work_date,
    gross_sen: parseMoneyToSen(values.gross, "Gross income"),
    hours_hundredths: parseHoursToHundredths(values.hours),
    petrol_sen: parseMoneyToSen(values.petrol, "Petrol"),
    rental_sen: parseMoneyToSen(values.rental, "Car rental"),
    other_sen: parseMoneyToSen(values.other, "Other expenses"),
  };
  if (state.editing) body.expected_revision = state.editing.revision;
  return body;
}

function setDraftFromStored(draft) {
  if (!validateDraftRequest(draft.pending)) {
    throw new Error("The saved retry request does not match its saved form.");
  }
  setFormValues(draft.form);
  state.editing = draft.editing;
  state.pending = draft.pending;
  state.draftDirty = true;
  elements.entryHeading.textContent = state.editing ? "Edit daily entry" : "Add an entry";
  elements.submitEntry.textContent = state.editing ? "Save changes" : "Save to cloud";
  elements.entryDate.readOnly = Boolean(state.editing);
  elements.draftNote.textContent = state.pending
    ? "A save is waiting to be retried. Retry uses the same request key to avoid duplicate records."
    : "Restored local draft. Review it and save when ready.";
  elements.draftNote.className = "draft-note draft-warning";
  updatePendingControls();
}

function renderDashboard(totals, serverSummary, entries) {
  const isDaily = state.period === "day";
  const netSen = isDaily ? totals.netSen : serverSummary.net_sen;
  const hoursHundredths = isDaily
    ? totals.hoursHundredths
    : Math.round(serverSummary.total_hours * 100);
  const rate = isDaily
    ? (entries[0]?.net_per_hour_rm ?? null)
    : serverSummary.weighted_net_per_hour_rm;
  const expenses = totals.petrolSen + totals.rentalSen + totals.otherSen;
  const bounds = periodBounds(state.period, state.dashboardDate);
  const goalDays = elapsedPeriodDays(state.period, state.dashboardDate);
  const progress = targetProgress(netSen, goalDays, DAILY_TARGET_SEN);

  elements.gross.textContent = formatMoney(totals.grossSen);
  elements.expenses.textContent = formatMoney(expenses);
  elements.expenseDetail.textContent =
    `Petrol ${formatMoney(totals.petrolSen)} · Rental ${formatMoney(totals.rentalSen)} · Other ${formatMoney(totals.otherSen)}`;
  elements.net.textContent = formatMoney(netSen);
  elements.hours.textContent = formatHours(hoursHundredths);
  elements.rate.textContent = rate === null ? "Unavailable" : `${formatMoney(Math.round(rate * 100))}/hr`;
  elements.periodCaption.textContent = state.period === "day"
    ? formatDate(state.dashboardDate)
    : `${formatDate(bounds.from)} – ${formatDate(bounds.to)}`;
  elements.targetDetail.textContent = goalDays === 1
    ? `Compared with ${formatMoney(DAILY_TARGET_SEN)} for this day`
    : `Compared with ${formatMoney(DAILY_TARGET_SEN)} × ${goalDays} elapsed days`;
  elements.targetValue.textContent = `${Math.round(progress.percent)}%`;
  elements.targetBar.value = progress.percent;
  elements.targetBar.textContent = `${Math.round(progress.percent)}%`;
  elements.lastUpdated.textContent = `Updated ${new Intl.DateTimeFormat("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date())}`;
}

function createTextElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function renderHistory() {
  const bounds = periodBounds(state.period, state.dashboardDate);
  const visibleEntries = state.role === "observer"
    ? state.entries.filter((entry) => entry.work_date >= bounds.from && entry.work_date <= bounds.to)
    : state.entries;
  const sorted = [...visibleEntries].sort((left, right) =>
    right.work_date.localeCompare(left.work_date) || right.entry_id.localeCompare(left.entry_id)
  );
  elements.historyHeading.textContent = state.role === "observer"
    ? `${state.period === "day" ? "Daily" : state.period === "week" ? "Weekly" : "Monthly"} earnings`
    : "Earnings history";
  elements.entryCount.textContent = `${sorted.length} ${sorted.length === 1 ? "day" : "days"}`;
  elements.historyList.replaceChildren();

  if (!sorted.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.append(
      createTextElement("strong", "", "No saved entries for this period"),
      createTextElement("p", "", state.role === "driver"
        ? "Add a daily record to see it in your history."
        : "Entries will appear here after the driver saves them."),
    );
    elements.historyList.append(empty);
    return;
  }

  for (const entry of sorted) {
    const card = document.createElement("article");
    card.className = "history-entry";
    const main = document.createElement("div");
    main.className = "entry-main";
    const heading = document.createElement("h3");
    heading.className = "entry-date";
    heading.textContent = formatDate(entry.work_date);
    main.append(
      heading,
      createTextElement("p", "entry-net", formatMoney(entry.net_sen)),
      createTextElement("p", "entry-meta",
        `Gross ${formatMoney(entry.gross_sen)} · Expenses ${formatMoney(entry.gross_sen - entry.net_sen)} · ${formatHours(entry.hours_hundredths)}`),
      createTextElement("p", "entry-meta",
        entry.net_per_hour_rm === null ? "Net/hour unavailable (0 hours)" : `${formatMoney(Math.round(entry.net_per_hour_rm * 100))} net/hour`),
    );
    const status = createTextElement(
      "span",
      `entry-status ${entry.net_sen >= DAILY_TARGET_SEN ? "on-target" : "below-target"}`,
      entry.net_sen >= DAILY_TARGET_SEN
        ? "Daily target met"
        : `${formatMoney(Math.max(0, DAILY_TARGET_SEN - entry.net_sen))} to target`,
    );
    card.append(main, status);
    if (state.role === "driver") {
      const actions = document.createElement("div");
      actions.className = "entry-actions";
      const edit = createTextElement("button", "text-button", "Edit entry");
      edit.type = "button";
      edit.setAttribute("aria-label", `Edit earnings for ${formatDate(entry.work_date)}`);
      edit.addEventListener("click", () => {
        beginEdit(entry);
        state.dashboardDate = entry.work_date;
        elements.dashboardDate.value = entry.work_date;
        void refreshDashboard();
      });
      actions.append(edit);
      card.append(actions);
    }
    elements.historyList.append(card);
  }
}

async function refreshHistory() {
  const requestId = ++state.historyRequest;
  const result = await requestApi("/api/entries");
  if (!Array.isArray(result.entries)) throw new Error("The entries response has an unexpected format.");
  if (requestId !== state.historyRequest) return;
  state.entries = result.entries;
  state.hasLoadedHistory = true;
  renderHistory();
}

async function refreshDashboard({ quiet = false } = {}) {
  const requestId = ++state.dashboardRequest;
  const selectedDate = state.dashboardDate;
  const selectedPeriod = state.period;
  const bounds = periodBounds(selectedPeriod, selectedDate);
  const query = new URLSearchParams({ from: bounds.from, to: bounds.to });
  try {
    const requests = [requestApi(`/api/entries?${query}`)];
    if (selectedPeriod !== "day") {
      requests.push(requestApi(`/api/summaries?period=${selectedPeriod}&date=${selectedDate}`));
    }
    const [entriesResponse, summaryResponse] = await Promise.all(requests);
    if (!Array.isArray(entriesResponse.entries)) throw new Error("The entries response has an unexpected format.");
    if (requestId !== state.dashboardRequest) return;

    const entries = entriesResponse.entries;
    const totals = summarizeEntries(entries);
    const serverSummary = summaryResponse || {
      net_sen: totals.netSen,
      total_hours: totals.hoursHundredths / 100,
      weighted_net_per_hour_rm: entries[0]?.net_per_hour_rm ?? null,
    };
    if (!Number.isSafeInteger(serverSummary.net_sen) ||
        !Number.isFinite(serverSummary.total_hours) ||
        !Number.isSafeInteger(totals.grossSen + totals.netSen)) {
      throw new Error("The earnings summary contains invalid totals.");
    }
    if (totals.netSen !== serverSummary.net_sen) {
      throw new Error("The summary and daily records do not match. Refresh before relying on these totals.");
    }
    renderDashboard(totals, serverSummary, entries);
    renderHistory();
    if (!quiet) setMessage("");
    return true;
  } catch (error) {
    setMessage(error.message, "error");
    return false;
  }
}

async function refreshData({ quiet = false } = {}) {
  const results = await Promise.allSettled([refreshHistory(), refreshDashboard({ quiet })]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) {
    setMessage(failed.reason.message, "error");
    return false;
  }
  return results[1].value !== false;
}

function makePendingRequest() {
  const body = apiBodyFromForm();
  if (state.editing) {
    return {
      key: crypto.randomUUID(),
      method: "PUT",
      path: `/api/entries/${body.work_date}`,
      body,
    };
  }
  return {
    key: crypto.randomUUID(),
    method: "POST",
    path: "/api/entries",
    body,
  };
}

async function sendPendingRequest() {
  if (!state.pending || state.saving) return;
  state.saving = true;
  elements.retrySave.disabled = true;
  elements.submitEntry.disabled = true;
  elements.entryError.textContent = "";
  try {
    await requestApi(state.pending.path, {
      method: state.pending.method,
      body: state.pending.body,
      idempotencyKey: state.pending.key,
    });
    const savedDate = state.pending.body.work_date;
    clearDraft();
    resetForm();
    setMessage(`Cloud save confirmed for ${formatDate(savedDate)}.`, "success");
    const refreshed = await refreshData({ quiet: true });
    if (refreshed) {
      if (state.role === "driver" && !state.draftDirty) prefillExpenses(elements.entryDate.value);
      setMessage(`Cloud save confirmed for ${formatDate(savedDate)}.`, "success");
    } else {
      setMessage(`Cloud save confirmed for ${formatDate(savedDate)}, but the dashboard could not refresh.`, "error");
    }
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 &&
        error.status !== 401 && error.status !== 403) {
      state.pending = null;
      state.draftDirty = true;
      updatePendingControls();
      persistDraft();
      elements.entryError.textContent = error.message;
      setMessage(error.status === 409
        ? "The saved record changed or already exists. Review the current history before saving again."
        : "The request was not accepted. Correct the entry and try again.", "error");
      await refreshData({ quiet: true });
    } else {
      state.draftDirty = true;
      persistDraft();
      elements.draftNote.textContent = state.draftWritable
        ? "Save not confirmed. Your draft is retained; use Retry cloud save to resend the same request."
        : "Save not confirmed and local draft storage is unavailable. Keep this page open and retry the save.";
      elements.draftNote.className = "draft-note draft-warning";
      setMessage(error.message, "error");
    }
  } finally {
    state.saving = false;
    elements.retrySave.disabled = false;
    elements.submitEntry.disabled = false;
    updatePendingControls();
  }
}

elements.entryForm.addEventListener("input", () => {
  if (!state.pending) {
    state.draftDirty = true;
    persistDraft();
  }
});

elements.entryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.pending) return;
  try {
    state.pending = makePendingRequest();
    state.draftDirty = true;
    persistDraft();
    updatePendingControls();
    await sendPendingRequest();
  } catch (error) {
    state.pending = null;
    updatePendingControls();
    elements.entryError.textContent = error.message;
  }
});

elements.retrySave.addEventListener("click", () => {
  void sendPendingRequest();
});

elements.cancelEdit.addEventListener("click", () => {
  resetForm({ clearStoredDraft: true });
  setMessage("Edit cancelled.");
});

elements.entryDate.addEventListener("change", () => {
  if (state.pending) return;
  const existing = state.entries.find((entry) => entry.work_date === elements.entryDate.value);
  if (existing) {
    beginEdit(existing);
  } else {
    state.editing = null;
    elements.entryDate.readOnly = false;
    elements.entryHeading.textContent = "Add an entry";
    elements.submitEntry.textContent = "Save to cloud";
    elements.cancelEdit.hidden = true;
    prefillExpenses(elements.entryDate.value);
    state.draftDirty = true;
    persistDraft();
    updatePendingControls();
  }
});

elements.dashboardDate.addEventListener("change", () => {
  state.dashboardDate = elements.dashboardDate.value;
  void refreshDashboard();
});

elements.periodSelect.addEventListener("change", () => {
  state.period = elements.periodSelect.value;
  renderHistory();
  void refreshDashboard();
});

function setupDraftStore() {
  try {
    state.draftStore = createDraftStore(window.localStorage, state.userId);
    const draft = state.draftStore.load();
    if (!draft) return;
    setDraftFromStored(draft);
    if (state.pending) {
      elements.entryError.textContent = "A previous save was not confirmed. Retry it to check the same request safely.";
    }
  } catch (error) {
    state.draftWritable = false;
    elements.draftNote.textContent = `Could not load or retain a local draft: ${error.message}. Your saved data is unchanged.`;
    elements.draftNote.className = "draft-note draft-warning";
    setMessage(elements.draftNote.textContent, "error");
  }
}

async function initialize() {
  elements.dashboardDate.value = state.dashboardDate;
  elements.entryDate.value = state.dashboardDate;
  try {
    const identity = await requestApi("/api/me");
    if (!identity || !["driver", "observer"].includes(identity.role) || typeof identity.user_id !== "string") {
      throw new Error("The account response is invalid. Contact the application administrator.");
    }
    state.role = identity.role;
    state.userId = identity.user_id;
    elements.userRole.textContent = identity.role === "driver" ? "Driver" : "Observer";
    elements.userRole.hidden = false;
    elements.driverPanel.hidden = identity.role !== "driver";
    elements.accessState.hidden = true;
    elements.appShell.hidden = false;
    setMessage("Connected securely.", "success");

    if (state.role === "driver") setupDraftStore();
    let startupWarning = "";
    const loadResults = await Promise.allSettled([
      refreshHistory(),
      requestApi("/api/defaults"),
    ]);
    if (loadResults[0].status === "rejected") {
      startupWarning = `Could not load saved history: ${loadResults[0].reason.message}`;
    }
    if (loadResults[1].status === "fulfilled" && loadResults[1].value.defaults) {
      state.defaults = loadResults[1].value.defaults;
    } else if (loadResults[1].status === "rejected") {
      startupWarning = `Could not load recurring expenses: ${loadResults[1].reason.message}`;
    }
    if (state.role === "driver" && !state.draftDirty) prefillExpenses(state.dashboardDate);
    await refreshDashboard();
    if (state.role === "driver" && !state.draftDirty) {
      const existing = state.entries.find((entry) => entry.work_date === state.dashboardDate);
      if (existing) beginEdit(existing);
    }
    updatePendingControls();
    if (startupWarning) setMessage(startupWarning, "error");
    else if (!elements.appMessage.textContent && !state.pending) setMessage("Connected securely.", "success");
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 401) {
      setAccessMessage("Sign-in required", "Sign in through your organization’s Cloudflare Access page, then reload this page.");
    } else if (status === 403) {
      setAccessMessage("Account not authorized", "This identity does not have an active Driver or Observer account.");
    } else {
      setAccessMessage("Earnings service unavailable", error.message);
    }
    setMessage(error.message, "error");
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.role) void refreshData({ quiet: true });
});
window.addEventListener("online", () => {
  if (state.role) void refreshData();
});
window.setInterval(() => {
  if (state.role === "observer" && document.visibilityState === "visible") {
    void refreshData({ quiet: true });
  }
}, 60_000);

void initialize();
