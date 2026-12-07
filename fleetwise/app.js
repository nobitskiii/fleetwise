const KEY = "fleetwise-v1";
// Phones opening Fleetwise over plain http have no randomUUID, so make the same kind of id here.
crypto.randomUUID ||= () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) => (digit ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (digit / 4)))).toString(16));
let state = load();
if (!Array.isArray(state.stations)) state.stations = ["Central Office", "Station 01", "Station 02", "Station 03", "Station 04"];
if (!Array.isArray(state.feedback)) state.feedback = [];
if (!Array.isArray(state.generatedReports)) state.generatedReports = [];
// Keep administrator requests for station maintenance reports with the fleet data.
if (!Array.isArray(state.reportRequests)) state.reportRequests = [];
// Keep saved forecasts and their reviewed outcomes so the pilot can be evaluated.
if (!Array.isArray(state.maintenancePredictions)) state.maintenancePredictions = [];
// Keep recurring service intervals and their completed-service history.
if (!Array.isArray(state.maintenanceSchedules)) state.maintenanceSchedules = [];
if (!Array.isArray(state.maintenanceScheduleHistory)) state.maintenanceScheduleHistory = [];
// Older repair rows did not record who submitted them; attribute station-assigned legacy rows to that station.
state.repairs.forEach((report) => {
  if (report.submittedByRole || report.adminReadAt) return;
  const vehicle = state.vehicles.find((item) => item.id === report.vehicleId);
  if (!vehicle?.station || vehicle.station === "Unassigned") return;
  report.submittedByRole = "station";
  report.submittedByStation = vehicle.station;
  report.adminReadAt = null;
  report.createdAt ||= report.date ? new Date(report.date + "T12:00:00").toISOString() : new Date().toISOString();
});
let role = null,
  station = null;
let currentNav = "dashboard";
let selectedStationDetail = "";
let selectedStationFeature = "vehicles";
let forecastHistoryFilter = "all";
let stationInboxReplyId = "";
let adminChatStation = "";
const adminChatDrafts = new Map();
let editingMaintenanceScheduleId = "";
      // Register the handoff early so a later dashboard error cannot block login.
      window.fleetwiseOnLogin = (signedInRole, signedInStation) => {
        role = signedInRole;
        station = signedInStation;
        document.getElementById("welcomeScreen").classList.add("hidden");
        document.getElementById("loginScreen").classList.add("hidden");
        document.getElementById("appShell").classList.remove("hidden");
        // Update the top-right account menu for the person who just signed in.
        setProfileMenuOpen(false);
        document.getElementById("logoutBtn").onclick = () => (FleetwiseServer.online ? FleetwiseServer.logout() : location.reload());
        applyRole();
        // Pick the landing page so signing in only shows the panels for that page.
        nav(role === "station" ? "vehicles" : "dashboard");
      };
function load() {
  // A published site gets its records from the server after sign-in.
  if (FleetwiseServer.online) return { vehicles: [], repairs: [] };
  try {
    return (
      JSON.parse(localStorage.getItem(KEY)) || {
        vehicles: [],
        repairs: [],
      }
    );
  } catch {
    return { vehicles: [], repairs: [] };
  }
}
function persist() {
  if (FleetwiseServer.online) return FleetwiseServer.sync();
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    alert("This browser's storage is full, so the last change was not saved.");
  }
}
function save() {
  document.querySelector(".live").innerHTML =
    `<span class="dot"></span> ${FleetwiseServer.online ? "Saving…" : "Saved on this browser"}`;
  persist();
  render();
}
// Show or hide the account menu and keep its accessibility label in sync.
function setProfileMenuOpen(isOpen) {
  const panel = document.getElementById("profileMenuPanel");
  const button = document.getElementById("profileMenuToggle");
  panel.hidden = !isOpen;
  button.setAttribute("aria-expanded", String(isOpen));
}
function esc(s = "") {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}
function money(n) {
  return (
    "₱" + Number(n || 0).toLocaleString("en-PH", Number.isInteger(Number(n || 0)) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}
// Estimate distance traveled from odometer readings submitted with repair reports.
function odometerDistance(vehicleId) {
  const readings = state.repairs
    .filter((report) => report.vehicleId === vehicleId && String(report.odometer ?? "").trim() !== "")
    .map((report) => ({ km: Number(report.odometer), date: String(report.date || ""), createdAt: String(report.createdAt || "") }))
    .filter((reading) => Number.isFinite(reading.km) && reading.km >= 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  if (!readings.length) return { latest: null, traveled: 0, readingCount: 0 };
  let traveled = 0;
  for (let index = 1; index < readings.length; index++) {
    const increase = readings[index].km - readings[index - 1].km;
    // Ignore a negative delta, which may come from an odometer reset or data entry mistake.
    if (increase >= 0) traveled += increase;
  }
  return { latest: readings[readings.length - 1].km, traveled, readingCount: readings.length };
}
function formatDistance(kilometers) {
  return `${Number(kilometers || 0).toLocaleString("en-PH", { maximumFractionDigits: 1 })} km`;
}
function age(v) {
  if (!v.acquired) return null;
  let d = new Date(v.acquired),
    now = new Date();
  return Math.max(0, (now - d) / (365.2425 * 864e5));
}
function yrSpend(id) {
  let y = new Date().getFullYear();
  return state.repairs
    .filter((r) => r.vehicleId === id && new Date(r.date).getFullYear() === y)
    .reduce((a, r) => a + Number(r.cost || 0), 0);
}
// Calculate the table's repair total using the selected time window.
function repairSpend(id, period = "ytd") {
  const now = new Date();
  const start = period === "month"
    ? new Date(now.getFullYear(), now.getMonth(), 1)
    : period === "year"
      ? new Date(now.getFullYear() - 1, now.getMonth(), now.getDate())
      : new Date(now.getFullYear(), 0, 1);
  return state.repairs.filter((r) => {
    if (r.vehicleId !== id) return false;
    if (period === "all") return true;
    const date = new Date((r.date || "") + "T00:00:00");
    return !Number.isNaN(date.getTime()) && date >= start && date <= now;
  }).reduce((sum, r) => sum + Number(r.cost || 0), 0);
}
function ratio(v) {
  let s = yrSpend(v.id);
  return v.replacementCost ? s / Number(v.replacementCost) : 0;
}
function lifeLeft(v) {
  let a = age(v);
  return a == null || !v.usefulLife ? null : Number(v.usefulLife) - a;
}
function inWatch(v) {
  return (lifeLeft(v) != null && lifeLeft(v) <= 1) || ratio(v) >= 0.75;
}
// Take an administrator from a dashboard alert to the matching fleet record.
function viewVehicleFromAlert(vehicleId) {
  if (role !== "admin") return;
  const vehicle = state.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return toast("That vehicle could not be found.");
  nav("vehicles");
  showDetail(vehicleId);
}
// Build an explainable early-warning score from maintenance and asset history.
// This is a transparent pilot score, not a trained machine-learning model.
function maintenanceForecast(vehicle) {
  const now = Date.now();
  const yearAgo = now - 365.25 * 86400000;
  const recentReports = state.repairs.filter((report) => {
    if (report.vehicleId !== vehicle.id || !report.date) return false;
    const timestamp = new Date(report.date + "T12:00:00").getTime();
    return Number.isFinite(timestamp) && timestamp >= yearAgo && timestamp <= now;
  });
  const recentSpend = recentReports.reduce((sum, report) => sum + Number(report.cost || 0), 0);
  const replacementCost = Number(vehicle.replacementCost || 0);
  const repairRatio = replacementCost > 0 ? recentSpend / replacementCost : 0;
  const remainingLife = lifeLeft(vehicle);
  const categoryCounts = {};
  recentReports.forEach((report) => {
    const category = String(report.category || "").trim().toLowerCase();
    if (category) categoryCounts[category] = (categoryCounts[category] || 0) + 1;
  });
  const repeatedRepair = Object.entries(categoryCounts).sort((a, b) => b[1] - a[1])[0];
  const odometer = odometerDistance(vehicle.id);
  let score = 0;
  const reasons = [];

  if (vehicle.status === "Maintenance") {
    score += 15;
    reasons.push("Currently marked unserviceable");
  }
  if (remainingLife !== null && remainingLife <= 0) {
    score += 35;
    reasons.push("Recorded economic useful life has been reached");
  } else if (remainingLife !== null && remainingLife <= 1) {
    score += 25;
    reasons.push("Useful life is within one year of its limit");
  } else if (remainingLife !== null && remainingLife <= 2) {
    score += 12;
    reasons.push("Useful life is within two years of its limit");
  }
  if (repairRatio >= 1) {
    score += 30;
    reasons.push("Past-year repairs reached the replacement estimate");
  } else if (repairRatio >= 0.75) {
    score += 22;
    reasons.push("Past-year repairs are at least 75% of replacement cost");
  } else if (repairRatio >= 0.5) {
    score += 12;
    reasons.push("Past-year repairs are at least 50% of replacement cost");
  }
  if (recentReports.length >= 5) {
    score += 20;
    reasons.push(`${recentReports.length} repair reports were recorded in the past year`);
  } else if (recentReports.length >= 3) {
    score += 14;
    reasons.push(`${recentReports.length} repair reports were recorded in the past year`);
  } else if (recentReports.length >= 2) {
    score += 8;
    reasons.push(`${recentReports.length} repair reports were recorded in the past year`);
  }
  if (repeatedRepair && repeatedRepair[1] >= 2) {
    score += 10;
    reasons.push(`${repeatedRepair[1]} reports repeat the ${repeatedRepair[0]} repair category`);
  }

  score = Math.min(100, score);
  const level = score >= 65 ? "High" : score >= 35 ? "Watch" : "Routine";
  const coverage = recentReports.length >= 3 && odometer.readingCount >= 2
    ? "Good history coverage"
    : recentReports.length || odometer.readingCount
      ? "Limited history coverage"
      : "Very limited history";
  const dataWarnings = [];
  if (replacementCost > 0 && recentSpend > replacementCost) {
    dataWarnings.push(`Verify the amounts: past-year repair spend is ${Math.round(repairRatio * 100)}% of the replacement estimate.`);
  }
  return {
    score,
    level,
    reasons: reasons.length ? reasons : ["No elevated risk signals in the recorded history"],
    coverage,
    reportCount: recentReports.length,
    odometerCount: odometer.readingCount,
    recentSpend,
    dataWarnings,
  };
}
// Identify repeated snapshots without deleting or changing the user's saved history.
function findPossibleDuplicateForecasts(predictions) {
  const groups = new Map();
  predictions.forEach((prediction) => {
    const created = new Date(prediction.createdAt);
    const dayKey = Number.isNaN(created.getTime())
      ? String(prediction.createdAt || "unknown")
      : `${created.getFullYear()}-${created.getMonth() + 1}-${created.getDate()}`;
    const key = JSON.stringify([prediction.vehicleId, dayKey, prediction.riskLevel, Number(prediction.score), prediction.reasons || []]);
    groups.set(key, [...(groups.get(key) || []), prediction]);
  });
  const duplicateIds = new Set();
  let extraCount = 0;
  groups.forEach((group) => {
    if (group.length < 2) return;
    extraCount += group.length - 1;
    group.forEach((prediction) => duplicateIds.add(prediction.id));
  });
  return { duplicateIds, extraCount };
}
// Show explainable estimates and let an administrator record forecast outcomes.
function renderPredictiveMaintenance() {
  const root = document.getElementById("predictiveMaintenanceContent");
  if (!root) return;
  const vehicles = state.vehicles
    .filter((vehicle) => vehicle.status !== "Disposed")
    .map((vehicle) => ({ vehicle, forecast: maintenanceForecast(vehicle) }))
    .sort((a, b) => b.forecast.score - a.forecast.score);
  const predictions = state.maintenancePredictions.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const duplicateReview = findPossibleDuplicateForecasts(predictions);
  const unresolved = predictions.filter((prediction) => !prediction.outcome).length;
  const overdueReviews = predictions.filter((prediction) => !prediction.outcome && prediction.reviewBy && new Date(prediction.reviewBy).getTime() < Date.now()).length;
  const issueFound = predictions.filter((prediction) => prediction.outcome === "issue-found").length;
  const noIssueFound = predictions.filter((prediction) => prediction.outcome === "no-issue-found").length;
  const vehicleCards = vehicles.length ? vehicles.map(({ vehicle, forecast }) => {
    const vehiclePredictions = predictions.filter((prediction) => prediction.vehicleId === vehicle.id);
    const pending = vehiclePredictions.find((prediction) => !prediction.outcome);
    const latestPrediction = vehiclePredictions[0];
    const reasons = forecast.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("");
    const pendingReviewDate = pending && new Date(pending.reviewBy);
    const pendingOverdue = pendingReviewDate && !Number.isNaN(pendingReviewDate.getTime()) && Date.now() > pendingReviewDate.getTime();
    const latestReviewDate = latestPrediction && new Date(latestPrediction.reviewBy || new Date(new Date(latestPrediction.createdAt).getTime() + 30 * 86400000));
    const reviewWindowOpen = latestReviewDate && !Number.isNaN(latestReviewDate.getTime()) && Date.now() < latestReviewDate.getTime();
    const lastForecast = pending
      ? `<div class="prediction-pending ${pendingOverdue ? "is-overdue" : ""}">Forecast recorded ${esc(new Date(pending.createdAt).toLocaleDateString("en-PH"))} · ${pendingOverdue ? "review overdue" : `review by ${esc(pendingReviewDate.toLocaleDateString("en-PH"))}`}</div>`
      : reviewWindowOpen
        ? `<div class="prediction-pending">Forecast reviewed · next forecast available ${esc(latestReviewDate.toLocaleDateString("en-PH"))}</div>`
        : `<button class="btn secondary" onclick="recordMaintenanceForecast('${escId(vehicle.id)}')">Record forecast for review</button>`;
    const dataWarnings = forecast.dataWarnings.map((warning) => `<div class="prediction-data-warning">${esc(warning)}</div>`).join("");
    return `<article class="prediction-card"><div class="prediction-card-head"><div><b>${esc(vehicle.name || vehicle.plate || `${vehicle.make || ""} ${vehicle.model || "Vehicle"}`)}</b><small>${esc(vehicle.plate || "No plate")} · ${esc(vehicle.station || "Unassigned")}</small></div><span class="prediction-risk ${forecast.level.toLowerCase()}">${forecast.level} · ${forecast.score}/100</span></div><div class="prediction-meter"><span class="${forecast.level.toLowerCase()}" style="width:${forecast.score}%"></span></div><div class="prediction-card-content"><div><b>Signals from history</b><ul>${reasons}</ul></div><div class="prediction-coverage"><b>${esc(forecast.coverage)}</b><small>${forecast.reportCount} repair report(s) in past year · ${forecast.odometerCount} odometer reading(s)</small>${vehicle.replacementCost ? `<small>Past-year repair spend: ${money(forecast.recentSpend)} of ${money(vehicle.replacementCost)} replacement estimate</small>` : "<small>Add a replacement cost estimate to compare repair spending.</small>"}</div></div>${dataWarnings}<div class="prediction-card-foot"><small>Suggested action: ${forecast.level === "High" ? "schedule an inspection soon" : forecast.level === "Watch" ? "review at the next service check" : "continue routine checks"}. This is a review priority, not a failure probability.</small>${lastForecast}</div></article>`;
  }).join("") : '<div class="forecast-empty"><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 16 2-7h12l2 7M3 16h18M6 16v2m12-2v2M7 12h10"/></svg></span><b>No vehicles to check yet</b><p>Add a vehicle to see its maintenance estimate here.</p><button type="button" class="btn primary" onclick="addVehicle()">+ Add vehicle</button></div>';
  const filteredPredictions = predictions.filter((prediction) => forecastHistoryFilter === "all" || (forecastHistoryFilter === "pending" ? !prediction.outcome : prediction.outcome === forecastHistoryFilter));
  const history = filteredPredictions.length ? filteredPredictions.map((prediction) => {
    const created = new Date(prediction.createdAt).toLocaleString("en-PH", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const due = new Date(prediction.reviewBy).toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" });
    const predictionOverdue = !prediction.outcome && prediction.reviewBy && new Date(prediction.reviewBy).getTime() < Date.now();
    const outcome = prediction.outcome === "issue-found" ? "Issue found" : prediction.outcome === "no-issue-found" ? "No issue found" : predictionOverdue ? "Review overdue" : "Awaiting review";
    const outcomeActions = prediction.outcome
      ? `<span class="prediction-outcome ${prediction.outcome}">${outcome} · ${esc(new Date(prediction.outcomeAt).toLocaleDateString("en-PH"))}</span>`
      : `<div class="prediction-outcome-actions"><button class="btn secondary" onclick="recordMaintenanceOutcome('${escId(prediction.id)}','issue-found')">Issue found</button><button class="btn secondary" onclick="recordMaintenanceOutcome('${escId(prediction.id)}','no-issue-found')">No issue found</button></div>`;
    const duplicateTag = duplicateReview.duplicateIds.has(prediction.id) ? '<span class="prediction-duplicate-tag">Possible duplicate snapshot</span>' : "";
    const removeDuplicate = duplicateReview.duplicateIds.has(prediction.id)
      ? `<button class="btn danger" onclick="deleteMaintenanceForecast('${escId(prediction.id)}')">Remove duplicate</button>`
      : "";
    return `<article class="prediction-history-row"><div><b>${esc(prediction.vehicleName || "Vehicle")} · ${esc(prediction.riskLevel)} (${Number(prediction.score)} / 100)</b><small>Forecast ${esc(created)} · review by ${esc(due)} · ${outcome}</small>${duplicateTag}${prediction.reviewNotes ? `<p class="forecast-review-notes">${esc(prediction.reviewNotes)}</p>` : ""}</div><div class="prediction-history-actions">${outcomeActions}<button type="button" class="btn secondary" onclick="editForecastReview('${escId(prediction.id)}')">Review notes / defer</button>${removeDuplicate}</div></article>`;
  }).join("") : '<div class="forecast-empty"><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5m-5 4h5"/></svg></span><b>No forecasts here yet</b><p>Forecasts you record for review will appear in this list.</p></div>';
  const duplicateNotice = duplicateReview.extraCount
    ? `<div class="prediction-duplicate-notice"><b>${duplicateReview.extraCount} possible duplicate forecast record(s)</b><span>Matching vehicle, date, score, and signals were found. Existing history is preserved; remove only entries you confirm are duplicates.</span></div>`
    : "";
  root.innerHTML = `<div class="prediction-disclaimer"><div><b>Early-warning pilot</b> · Rule-based estimates, not a guaranteed prediction.</div><p>Scores use transparent rules on useful life, repair spending, repeat repair categories, and current status. They are not generated by a trained AI model and do not predict a guaranteed failure. Forecasts and review outcomes are saved in this browser; those labeled outcomes can support a future trained model once enough consistent history is available. Review the evidence before acting.</p></div><div class="forecast-workspace"><div class="prediction-metrics"><button type="button" class="forecast-summary-tab" data-forecast-view="all"><small>Forecast records</small><span class="forecast-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5m-5 4h5"/></svg></span><b>${predictions.length}</b></button><button type="button" class="forecast-summary-tab" data-forecast-view="pending"><small>Awaiting review</small><span class="forecast-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg></span><b>${unresolved}</b>${overdueReviews ? `<span class="prediction-metric-note">${overdueReviews} overdue</span>` : ""}</button><button type="button" class="forecast-summary-tab" data-forecast-view="issue-found"><small>Issue found</small><span class="forecast-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.8 19.5h18.4zM12 10v4m0 2.5h.01"/></svg></span><b>${issueFound}</b></button><button type="button" class="forecast-summary-tab" data-forecast-view="no-issue-found"><small>No issue found</small><span class="forecast-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8 12.5 2.7 2.500L16 9.5"/></svg></span><b>${noIssueFound}</b></button></div><div class="forecast-workspace-content">${duplicateNotice}<h3 class="forecast-heading">Vehicle estimates</h3><div class="prediction-list">${vehicleCards}</div><section id="forecastOutcomeResults" class="prediction-history" tabindex="-1"><div class="prediction-history-head"><h3>Forecast outcome tracking</h3></div>${history}</section></div></div>`;
  root.querySelectorAll("[data-forecast-view]").forEach((button) => {
    const selected = button.dataset.forecastView === forecastHistoryFilter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.addEventListener("click", () => {
      forecastHistoryFilter = button.dataset.forecastView;
      renderPredictiveMaintenance();
      const results = document.getElementById("forecastOutcomeResults");
      results.scrollIntoView({ behavior: "smooth", block: "start" });
      results.focus({ preventScroll: true });
    });
  });
}
// Save a dated estimate so its later inspection result can be compared.
function recordMaintenanceForecast(vehicleId) {
  if (role !== "admin") return toast("Administrator access is required to record forecasts.");
  const vehicle = state.vehicles.find((item) => item.id === vehicleId && item.status !== "Disposed");
  if (!vehicle) return;
  const vehiclePredictions = state.maintenancePredictions
    .filter((prediction) => prediction.vehicleId === vehicleId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (vehiclePredictions.some((prediction) => !prediction.outcome)) {
    return toast("Record the outcome of the open forecast before creating another.");
  }
  const latestPrediction = vehiclePredictions[0];
  if (latestPrediction) {
    const nextReviewDate = new Date(latestPrediction.reviewBy || new Date(latestPrediction.createdAt).getTime() + 30 * 86400000);
    if (!Number.isNaN(nextReviewDate.getTime()) && Date.now() < nextReviewDate.getTime()) {
      return toast(`A forecast already exists for this vehicle. You can record another after ${nextReviewDate.toLocaleDateString("en-PH")}.`);
    }
  }
  const forecast = maintenanceForecast(vehicle);
  const createdAt = new Date();
  const reviewBy = new Date(createdAt.getTime() + 30 * 86400000);
  state.maintenancePredictions.push({
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    vehicleId,
    vehicleName: `${vehicle.plate || vehicle.name || "Vehicle"} · ${vehicle.make || ""} ${vehicle.model || ""}`.trim(),
    riskLevel: forecast.level,
    score: forecast.score,
    reasons: forecast.reasons,
    createdAt: createdAt.toISOString(),
    reviewBy: reviewBy.toISOString(),
    outcome: "",
    outcomeAt: "",
  });
  save();
  toast("Forecast saved for outcome review.");
}
// Record an inspection result for the selected forecast snapshot.
function recordMaintenanceOutcome(predictionId, outcome) {
  if (role !== "admin") return toast("Administrator access is required to update forecast outcomes.");
  const prediction = state.maintenancePredictions.find((item) => item.id === predictionId);
  if (!prediction || !["issue-found", "no-issue-found"].includes(outcome)) return;
  prediction.outcome = outcome;
  prediction.outcomeAt = new Date().toISOString();
  save();
  toast("Forecast outcome saved.");
}
function editForecastReview(id) {
  if (role !== "admin") return;
  const item = state.maintenancePredictions.find((row) => row.id === id);
  if (!item) return;
  modal("Review notes", esc(item.vehicleName || "Vehicle"), '<form id="forecastNotesForm" class="form"><div class="field"><label for="forecastNotes">Inspection findings or reason for deferring</label><textarea id="forecastNotes" maxlength="2000" rows="4">' + esc(item.reviewNotes || '') + '</textarea></div><div class="field"><label for="forecastDue">Review due date</label><input id="forecastDue" type="date" required value="' + esc(localDateValue(new Date(item.reviewBy))) + '"></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button type="submit" class="btn primary">Save notes and date</button></div></form>');
  document.getElementById("forecastNotesForm").onsubmit = (event) => {
    event.preventDefault();
    if (role !== "admin" || !state.maintenancePredictions.includes(item)) return;
    const notes = document.getElementById("forecastNotes").value.trim();
    const date = document.getElementById("forecastDue").value;
    const due = new Date(date + 'T23:59:59');
    if (notes.length > 2000 || !date || !Number.isFinite(due.getTime())) return;
    item.reviewNotes = notes;
    item.reviewBy = due.toISOString();
    save(); closeModal(); toast("Review notes saved.");
  };
}
// Let an administrator remove only after confirming a flagged duplicate snapshot.
function deleteMaintenanceForecast(predictionId) {
  if (role !== "admin") return toast("Administrator access is required to remove forecast records.");
  const prediction = state.maintenancePredictions.find((item) => item.id === predictionId);
  if (!prediction) return;
  if (!window.confirm(`Remove this forecast for ${prediction.vehicleName || "the vehicle"}? This also removes its recorded outcome.`)) return;
  state.maintenancePredictions = state.maintenancePredictions.filter((item) => item.id !== predictionId);
  save();
  toast("Forecast record removed.");
}
// Return the local calendar date in the format used by date inputs.
function localDateValue(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
// Use repair and completed-service readings so a service can start an odometer interval.
function latestVehicleOdometer(vehicleId) {
  const readings = [
    ...state.repairs
      .filter((report) => report.vehicleId === vehicleId && String(report.odometer ?? "").trim() !== "")
      .map((report) => ({ value: Number(report.odometer), date: String(report.date || ""), timestamp: String(report.createdAt || "") })),
    ...state.maintenanceScheduleHistory
      .filter((entry) => entry.vehicleId === vehicleId && entry.completedOdometer != null && String(entry.completedOdometer).trim() !== "")
      .map((entry) => ({ value: Number(entry.completedOdometer), date: String(entry.completedDate || ""), timestamp: String(entry.completedAt || "") })),
  ].filter((reading) => Number.isFinite(reading.value) && reading.value >= 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.timestamp.localeCompare(b.timestamp));
  return readings.length ? readings[readings.length - 1].value : null;
}
// Calculate a recurring schedule's visible state from its chosen interval type.
function maintenanceScheduleStatus(schedule, vehicle) {
  if (schedule.intervalType === "date") {
    if (!schedule.nextDueDate) return { key: "missing", label: "Set due date", detail: "No next due date set" };
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dueDate = new Date(schedule.nextDueDate + "T00:00:00");
    const daysUntil = Math.round((dueDate - today) / 86400000);
    if (daysUntil < 0) return { key: "overdue", label: "Overdue", detail: `Overdue by ${Math.abs(daysUntil)} day(s)` };
    if (daysUntil === 0) return { key: "due", label: "Due today", detail: "Scheduled for today" };
    if (daysUntil <= 30) return { key: "due-soon", label: "Due soon", detail: `Due in ${daysUntil} day(s)` };
    return { key: "upcoming", label: "Upcoming", detail: `Due in ${daysUntil} day(s)` };
  }
  const currentOdometer = latestVehicleOdometer(vehicle.id);
  if (currentOdometer == null) return { key: "missing", label: "Odometer needed", detail: "Log an odometer reading to check this interval" };
  const remaining = Number(schedule.nextDueOdometer || 0) - currentOdometer;
  if (remaining < 0) return { key: "overdue", label: "Overdue", detail: `${formatDistance(Math.abs(remaining))} past due` };
  if (remaining === 0) return { key: "due", label: "Due now", detail: `Current reading: ${formatDistance(currentOdometer)}` };
  const warningDistance = Math.max(50, Math.min(500, Number(schedule.intervalKm || 0) * 0.1));
  if (remaining <= warningDistance) return { key: "due-soon", label: "Due soon", detail: `${formatDistance(remaining)} remaining` };
  return { key: "upcoming", label: "Upcoming", detail: `${formatDistance(remaining)} remaining` };
}
// Render schedules for administrators or only vehicles assigned to the station user.
function renderMaintenanceSchedule() {
  updateScheduleOdometerReference();
  const list = document.getElementById("maintenanceScheduleList");
  if (!list) return;
  const stationSelect = document.getElementById("scheduleStation");
  const vehicleSelect = document.getElementById("scheduleVehicle");
  const previousStation = stationSelect.value;
  const previousVehicle = vehicleSelect.value;
  const stationNames = [...new Set([...state.stations, ...state.vehicles.map((vehicle) => vehicle.station || "Unassigned")])];
  const stationFilter = document.getElementById("maintenanceScheduleStationFilter");
  const previousFilterStation = stationFilter.value;
  stationFilter.innerHTML = '<option value="">All stations</option>' + stationNames.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
  if (role === "station") {
    stationFilter.value = station || "";
    stationFilter.disabled = true;
  } else {
    stationFilter.disabled = false;
    if (stationNames.includes(previousFilterStation)) stationFilter.value = previousFilterStation;
  }
  const selectedStationFilter = role === "station" ? station : stationFilter.value;
  const vehicleFilter = document.getElementById("maintenanceScheduleVehicleFilter");
  updateMaintenanceScheduleVehicleFilterOptions(vehicleFilter.value);
  const selectedVehicleFilter = vehicleFilter.value;
  stationSelect.innerHTML = '<option value="">Choose a station</option>' + stationNames.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
  stationSelect.disabled = role === "station";
  if (role === "station") stationSelect.value = station || "";
  else if (stationNames.includes(previousStation)) stationSelect.value = previousStation;
  updateMaintenanceScheduleVehicleOptions(previousVehicle);

  const schedules = state.maintenanceSchedules
    .map((schedule) => ({ schedule, vehicle: state.vehicles.find((item) => item.id === schedule.vehicleId) }))
    .filter(({ schedule, vehicle }) => vehicle && vehicle.status !== "Disposed" && (
      role === "admin" || (role === "station" && String(vehicle.station || "").toLowerCase() === String(station || "").toLowerCase())
    ) && (!selectedStationFilter || String(vehicle.station || "Unassigned").toLowerCase() === String(selectedStationFilter).toLowerCase())
      && (!selectedVehicleFilter || vehicle.id === selectedVehicleFilter))
    .map((entry) => ({ ...entry, status: maintenanceScheduleStatus(entry.schedule, entry.vehicle) }))
    .sort((a, b) => {
      const order = { overdue: 0, due: 1, "due-soon": 2, missing: 3, upcoming: 4 };
      return order[a.status.key] - order[b.status.key] || String(a.schedule.serviceName).localeCompare(String(b.schedule.serviceName));
    });
  const history = state.maintenanceScheduleHistory
    .filter((entry) => {
      const vehicle = state.vehicles.find((item) => item.id === entry.vehicleId);
      const entryStation = vehicle?.station || entry.station || "Unassigned";
      return (role === "admin" || (role === "station" && vehicle && String(vehicle.station || "").toLowerCase() === String(station || "").toLowerCase()))
        && (!selectedStationFilter || String(entryStation).toLowerCase() === String(selectedStationFilter).toLowerCase())
        && (!selectedVehicleFilter || entry.vehicleId === selectedVehicleFilter);
    })
    .sort((a, b) => String(b.completedDate).localeCompare(String(a.completedDate)));
  const attentionCount = schedules.filter(({ status }) => ["overdue", "due", "due-soon"].includes(status.key)).length;
  const unreadCount = role === "admin"
    ? state.maintenanceScheduleHistory.filter((entry) => isStationSubmittedCompletion(entry) && !entry.adminReadAt).length
    : 0;
  document.getElementById("maintenanceScheduleSummary").textContent = `${schedules.length} schedule(s) · ${attentionCount} due soon or overdue`;
  document.getElementById("maintenanceScheduleBadge").textContent = unreadCount;
  document.getElementById("maintenanceScheduleBadge").classList.toggle("has-count", unreadCount > 0);

  const filter = document.querySelector("[data-schedule-filter].active")?.dataset.scheduleFilter || "all";
  if (filter === "completed") {
    list.innerHTML = renderMaintenanceScheduleHistory(history);
  } else {
    const filtered = filter === "due"
      ? schedules.filter(({ status }) => ["due", "due-soon"].includes(status.key))
      : filter === "overdue"
        ? schedules.filter(({ status }) => status.key === "overdue")
        : schedules;
    list.innerHTML = filtered.length ? filtered.map(({ schedule, vehicle, status }) => {
      const latestCompletion = history.find((entry) => entry.scheduleId === schedule.id);
      const nextDue = schedule.intervalType === "date"
        ? new Date(schedule.nextDueDate + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" })
        : formatDistance(schedule.nextDueOdometer);
      const interval = schedule.intervalType === "date" ? `Every ${Number(schedule.intervalDays)} day(s)` : `Every ${formatDistance(schedule.intervalKm)}`;
      const lastDone = latestCompletion
        ? `Last completed ${new Date(latestCompletion.completedDate + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" })}`
        : "No completion recorded yet";
      const latestUnread = role === "admin" && isStationSubmittedCompletion(latestCompletion) && !latestCompletion.adminReadAt;
      const latestReportView = role === "admin" && latestCompletion
        ? `<button type="button" class="btn secondary schedule-inline-view" onclick="viewMaintenanceCompletion('${escId(latestCompletion.id)}')">View</button>`
        : "";
      const stationActions = role === "station"
        ? `<button type="button" class="btn primary" onclick="completeMaintenanceSchedule('${escId(schedule.id)}')">Submit report</button>`
        : "";
      const adminActions = role === "admin"
        ? `<button type="button" class="btn secondary" onclick="editMaintenanceSchedule('${escId(schedule.id)}')">Edit</button><button type="button" class="btn danger" onclick="deleteMaintenanceSchedule('${escId(schedule.id)}')">Delete</button>`
        : "";
      const latestOdometer = latestVehicleOdometer(vehicle.id);
      return `<article class="maintenance-schedule-card"><div class="maintenance-schedule-card-head"><div><h3>${esc(schedule.serviceName)}</h3><small>${esc(vehicle.plate || vehicle.name || "No plate")} · ${esc(vehicle.make || "")} ${esc(vehicle.model || "")} · ${esc(vehicle.station || "Unassigned")}</small></div><span class="schedule-status ${status.key}">${esc(status.label)}</span></div><div class="maintenance-schedule-facts"><div><small>Next due</small><b>${esc(nextDue)}</b><small>${esc(status.detail)}</small></div><div><small>Repeat interval</small><b>${esc(interval)}</b><small>${esc(lastDone)}${latestUnread ? ' <span class="schedule-unread-badge">Unread</span>' : ""}${latestReportView}</small></div>${schedule.intervalType === "odometer" ? `<div><small>Latest odometer</small><b>${latestOdometer == null ? "Not recorded" : formatDistance(latestOdometer)}</b></div>` : ""}</div><div class="maintenance-schedule-actions">${stationActions}${adminActions}</div></article>`;
    }).join("") : '<div class="empty">No schedules match this filter.</div>';
  }
  const recentHistory = document.getElementById("maintenanceRecentHistory");
  recentHistory.classList.toggle("hidden", filter === "completed");
  document.getElementById("maintenanceScheduleHistory").innerHTML = history.length
    ? renderMaintenanceScheduleHistory(history.slice(0, 5))
    : '<div class="empty">No completed services recorded yet.</div>';
}
// Populate the schedule filter with active vehicles owned by the selected station.
function updateMaintenanceScheduleVehicleFilterOptions(selectedVehicleId = "") {
  const select = document.getElementById("maintenanceScheduleVehicleFilter");
  const stationFilter = document.getElementById("maintenanceScheduleStationFilter");
  if (!select || !stationFilter) return;
  const selectedStation = role === "station" ? station : stationFilter.value;
  const vehicles = state.vehicles.filter((vehicle) => vehicle.status !== "Disposed" &&
    (!selectedStation || String(vehicle.station || "Unassigned").toLowerCase() === String(selectedStation).toLowerCase()));
  select.innerHTML = '<option value="">All vehicles</option>' + vehicles.map((vehicle) => {
    const label = `${vehicle.plate || vehicle.name || "No plate"}${vehicle.model ? ` · ${vehicle.model}` : ""}${!selectedStation ? ` · ${vehicle.station || "Unassigned"}` : ""}`;
    return `<option value="${esc(vehicle.id)}">${esc(label)}</option>`;
  }).join("");
  if (vehicles.some((vehicle) => vehicle.id === selectedVehicleId)) select.value = selectedVehicleId;
}
// Keep the vehicle selector scoped to the station chosen in the schedule form.
// Use the same recorded reading that the schedule uses to calculate remaining distance.
function updateScheduleOdometerReference() {
  const vehicleId = document.getElementById("scheduleVehicle").value;
  const reference = document.getElementById("scheduleOdometerReference");
  const odometer = vehicleId ? latestVehicleOdometer(vehicleId) : null;
  reference.textContent = !vehicleId ? "" : odometer === null ? "Latest recorded odometer: Not recorded" : "Latest recorded odometer: " + formatDistance(odometer);
}
function updateMaintenanceScheduleVehicleOptions(selectedVehicleId = "") {
  const stationSelect = document.getElementById("scheduleStation");
  const vehicleSelect = document.getElementById("scheduleVehicle");
  const selectedStation = role === "station" ? station : stationSelect.value;
  const vehicles = state.vehicles.filter((vehicle) => vehicle.status !== "Disposed" &&
    String(vehicle.station || "Unassigned").toLowerCase() === String(selectedStation || "").toLowerCase());
  if (!selectedStation) {
    vehicleSelect.innerHTML = '<option value="">Choose a station first</option>';
    vehicleSelect.disabled = true;
    updateScheduleOdometerReference();
    return;
  }
  vehicleSelect.innerHTML = vehicles.length
    ? '<option value="">Choose a vehicle</option>' + vehicles.map((vehicle) => `<option value="${esc(vehicle.id)}">${esc(vehicle.plate || vehicle.name || "No plate")} · ${esc(vehicle.make || "")} ${esc(vehicle.model || "")}</option>`).join("")
    : '<option value="">No active vehicles at this station</option>';
  vehicleSelect.disabled = vehicles.length === 0;
  if (vehicles.some((vehicle) => vehicle.id === selectedVehicleId)) vehicleSelect.value = selectedVehicleId;
  updateScheduleOdometerReference();
}
// Format saved service completions for the station and administrator history lists.
function renderMaintenanceScheduleHistory(history) {
  if (!history.length) return '<div class="empty">No completed services recorded yet.</div>';
  return history.map((entry) => {
    const vehicle = state.vehicles.find((item) => item.id === entry.vehicleId);
    const date = new Date(entry.completedDate + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" });
    const odo = entry.completedOdometer != null ? ` · ${formatDistance(entry.completedOdometer)}` : "";
    const unread = role === "admin" && isStationSubmittedCompletion(entry) && !entry.adminReadAt;
    const review = role === "admin"
      ? `<div class="schedule-history-review">${unread ? '<span class="schedule-unread-badge">Unread</span>' : '<span class="schedule-status completed">Completed</span>'}<button type="button" class="btn secondary" onclick="viewMaintenanceCompletion('${escId(entry.id)}')">View</button>${unread ? `<button type="button" class="btn secondary" onclick="markMaintenanceCompletionRead('${escId(entry.id)}')">Mark read</button>` : ""}</div>`
      : `<span class="schedule-status completed">Completed</span>`;
    return `<article class="maintenance-history-row"><div><b>${esc(entry.serviceName)} · ${esc(vehicle?.plate || entry.vehicleName || "Vehicle")}</b><small>${esc(date)}${odo} · ${esc(entry.station || vehicle?.station || "Unassigned")}${entry.completedBy ? ` · ${esc(entry.completedBy)}` : ""}</small>${entry.notes ? `<small>${esc(entry.notes)}</small>` : ""}</div>${review}</article>`;
  }).join("");
}
// Legacy entries identify the submitting station by name; new entries store the role explicitly.
function isStationSubmittedCompletion(entry) {
  if (!entry) return false;
  if (entry.completedByRole) return entry.completedByRole === "station";
  return Boolean(entry.completedBy && entry.completedBy !== "Administrator");
}
// Only administrators can clear the unread marker on a station-submitted completion.
function markMaintenanceCompletionRead(completionId) {
  if (role !== "admin") return;
  const entry = state.maintenanceScheduleHistory.find((item) => item.id === completionId);
  if (!entry || !isStationSubmittedCompletion(entry)) return;
  entry.adminReadAt = new Date().toISOString();
  entry.adminReadBy = "Administrator";
  save();
}
// Open the submitted maintenance report; viewing an unread station report marks it read.
function viewMaintenanceCompletion(completionId) {
  if (role !== "admin") return;
  const entry = state.maintenanceScheduleHistory.find((item) => item.id === completionId);
  if (!entry) return toast("That maintenance report could not be found.");
  const vehicle = state.vehicles.find((item) => item.id === entry.vehicleId);
  const reportDate = new Date(entry.completedDate + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "long", year: "numeric" });
  if (isStationSubmittedCompletion(entry) && !entry.adminReadAt) {
    entry.adminReadAt = new Date().toISOString();
    entry.adminReadBy = "Administrator";
    save();
  }
  modal(
    "Maintenance report details",
    `${esc(vehicle?.plate || entry.vehicleName || "Vehicle")} · ${esc(vehicle?.make || "")} ${esc(vehicle?.model || "")}`,
    `<div class="schedule-completion-details"><div><small>Service item</small><b>${esc(entry.serviceName)}</b></div><div><small>Report date</small><b>${esc(reportDate)}</b></div><div><small>Station</small><b>${esc(entry.station || vehicle?.station || "Unassigned")}</b></div><div><small>Odometer</small><b>${entry.completedOdometer != null ? `${formatDistance(entry.completedOdometer)}` : "Not recorded"}</b></div><div><small>Submitted by</small><b>${esc(entry.completedBy || entry.station || "Station")}</b></div><div class="full"><small>Completion notes</small><p>${entry.notes ? esc(entry.notes) : "No notes provided."}</p></div></div><div class="form-actions"><button type="button" class="btn primary" onclick="closeModal()">Close</button></div>`,
  );
}
// Show the date or odometer inputs that match the selected interval basis.
function updateScheduleIntervalFields() {
  const type = document.getElementById("scheduleIntervalType").value;
  const dateMode = type === "date";
  document.getElementById("scheduleDateFields").classList.toggle("hidden", !dateMode);
  document.getElementById("scheduleOdometerFields").classList.toggle("hidden", dateMode);
  document.getElementById("scheduleNextDueDate").required = dateMode;
  document.getElementById("scheduleIntervalDays").required = dateMode;
  document.getElementById("scheduleNextDueOdometer").required = !dateMode;
  document.getElementById("scheduleIntervalKm").required = !dateMode;
}
// Create a new service interval or save edits made by an administrator.
function saveMaintenanceSchedule(event) {
  event.preventDefault();
  if (role !== "admin") return toast("Administrator access is required to manage service intervals.");
  const form = event.currentTarget;
  const selectedStation = document.getElementById("scheduleStation").value;
  if (!selectedStation) return toast("Choose the station for this service interval.");
  const vehicle = state.vehicles.find((item) => item.id === document.getElementById("scheduleVehicle").value && item.status !== "Disposed" && String(item.station || "Unassigned").toLowerCase() === selectedStation.toLowerCase());
  if (!vehicle) return toast("Choose an active vehicle assigned to the selected station.");
  const type = document.getElementById("scheduleIntervalType").value;
  const scheduleData = {
    station: selectedStation,
    vehicleId: vehicle.id,
    serviceName: document.getElementById("scheduleServiceName").value.trim(),
    intervalType: type,
    intervalDays: type === "date" ? Number(document.getElementById("scheduleIntervalDays").value) : 0,
    intervalKm: type === "odometer" ? Number(document.getElementById("scheduleIntervalKm").value) : 0,
    nextDueDate: type === "date" ? document.getElementById("scheduleNextDueDate").value : "",
    nextDueOdometer: type === "odometer" ? Number(document.getElementById("scheduleNextDueOdometer").value) : 0,
  };
  if (!scheduleData.serviceName) return toast("Enter the maintenance task name.");
  if (type === "date" && (!scheduleData.nextDueDate || scheduleData.intervalDays < 1)) return toast("Enter a due date and a valid day interval.");
  if (type === "odometer" && (!Number.isFinite(scheduleData.nextDueOdometer) || scheduleData.intervalKm < 1)) return toast("Enter a due odometer and a valid kilometer interval.");
  if (editingMaintenanceScheduleId) {
    const existing = state.maintenanceSchedules.find((item) => item.id === editingMaintenanceScheduleId);
    if (!existing) return toast("That maintenance schedule could not be found.");
    Object.assign(existing, scheduleData, { updatedAt: new Date().toISOString() });
  } else {
    state.maintenanceSchedules.push({
      id: crypto.randomUUID(),
      ...scheduleData,
      createdAt: new Date().toISOString(),
      createdBy: role,
    });
  }
  editingMaintenanceScheduleId = "";
  form.reset();
  updateScheduleIntervalFields();
  updateMaintenanceScheduleVehicleOptions();
  document.getElementById("maintenanceScheduleSubmit").textContent = "＋ Add schedule";
  document.getElementById("cancelScheduleEdit").classList.add("hidden");
  document.getElementById("scheduleFormHint").textContent = "";
  save();
  toast("Maintenance schedule saved.");
}
// Load an existing interval into the administrator form for editing.
function editMaintenanceSchedule(scheduleId) {
  if (role !== "admin") return;
  const schedule = state.maintenanceSchedules.find((item) => item.id === scheduleId);
  if (!schedule) return;
  editingMaintenanceScheduleId = scheduleId;
  const vehicle = state.vehicles.find((item) => item.id === schedule.vehicleId);
  const stationSelect = document.getElementById("scheduleStation");
  stationSelect.value = schedule.station || vehicle?.station || "Unassigned";
  updateMaintenanceScheduleVehicleOptions(schedule.vehicleId);
  document.getElementById("scheduleVehicle").value = schedule.vehicleId;
  document.getElementById("scheduleServiceName").value = schedule.serviceName;
  document.getElementById("scheduleIntervalType").value = schedule.intervalType;
  updateScheduleIntervalFields();
  document.getElementById("scheduleNextDueDate").value = schedule.nextDueDate || "";
  document.getElementById("scheduleIntervalDays").value = schedule.intervalDays || "";
  document.getElementById("scheduleNextDueOdometer").value = schedule.nextDueOdometer ?? "";
  document.getElementById("scheduleIntervalKm").value = schedule.intervalKm || "";
  document.getElementById("maintenanceScheduleSubmit").textContent = "Save changes";
  document.getElementById("cancelScheduleEdit").classList.remove("hidden");
  document.getElementById("scheduleFormHint").textContent = "";
  document.getElementById("maintenanceScheduleForm").scrollIntoView({ behavior: "smooth", block: "center" });
}
// Remove an interval while retaining any completed-service history.
function deleteMaintenanceSchedule(scheduleId) {
  if (role !== "admin") return;
  const schedule = state.maintenanceSchedules.find((item) => item.id === scheduleId);
  if (!schedule || !window.confirm(`Delete the ${schedule.serviceName} schedule? Completed service history will remain.`)) return;
  state.maintenanceSchedules = state.maintenanceSchedules.filter((item) => item.id !== scheduleId);
  if (editingMaintenanceScheduleId === scheduleId) cancelMaintenanceScheduleEdit();
  save();
  toast("Maintenance schedule deleted.");
}
// Record a completed service and advance the recurring schedule to its next interval.
function completeMaintenanceSchedule(scheduleId) {
  if (role !== "station") return toast("Only the assigned station can submit a service completion.");
  const schedule = state.maintenanceSchedules.find((item) => item.id === scheduleId);
  const vehicle = schedule && state.vehicles.find((item) => item.id === schedule.vehicleId);
  if (!schedule || !vehicle || String(vehicle.station || "").toLowerCase() !== String(station || "").toLowerCase()) {
    return toast("That maintenance schedule is not available.");
  }
  const latestOdometer = latestVehicleOdometer(vehicle.id);
  const odometerRequired = schedule.intervalType === "odometer";
  modal(
    "Submit maintenance report",
    `${schedule.serviceName} · ${vehicle.plate || vehicle.name || "Vehicle"}`,
    `<form id="scheduleCompletionForm" class="form"><div class="form-grid"><div class="field"><label>Completion date *</label><input name="completedDate" type="date" required max="${localDateValue()}" value="${localDateValue()}"></div><div class="field"><label>Odometer (km)${odometerRequired ? " *" : ""}</label><input name="completedOdometer" type="number" min="${latestOdometer ?? 0}" step="1" value="${latestOdometer ?? ""}" ${odometerRequired ? "required" : ""}></div><div class="field full"><label>Completion notes</label><textarea name="notes" placeholder="Work performed, parts used, reference…"></textarea></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Submit report</button></div></form>`,
  );
  document.getElementById("scheduleCompletionForm").onsubmit = (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const completedOdometer = data.completedOdometer === "" ? null : Number(data.completedOdometer);
    if (odometerRequired && (!Number.isFinite(completedOdometer) || completedOdometer < 0)) return toast("Enter the current odometer reading to advance this interval.");
    if (latestOdometer != null && completedOdometer != null && completedOdometer < latestOdometer) return toast(`Enter an odometer reading of at least ${formatDistance(latestOdometer)}.`);
    const completion = {
      id: crypto.randomUUID(),
      scheduleId: schedule.id,
      vehicleId: vehicle.id,
      vehicleName: vehicle.plate || vehicle.name || "Vehicle",
      station: vehicle.station || "Unassigned",
      serviceName: schedule.serviceName,
      completedDate: data.completedDate,
      completedAt: new Date().toISOString(),
      completedOdometer,
      notes: String(data.notes || "").trim(),
      completedBy: station,
      completedByRole: "station",
      adminReadAt: null,
    };
    state.maintenanceScheduleHistory.push(completion);
    if (schedule.intervalType === "date") {
      const nextDate = new Date(data.completedDate + "T00:00:00");
      nextDate.setDate(nextDate.getDate() + Number(schedule.intervalDays));
      schedule.nextDueDate = localDateValue(nextDate);
    } else {
      schedule.nextDueOdometer = completedOdometer + Number(schedule.intervalKm);
    }
    schedule.lastCompletedDate = data.completedDate;
    schedule.lastCompletedOdometer = completedOdometer;
    save();
    closeModal();
    toast("Maintenance report submitted and the next interval scheduled.");
  };
}
// Exit edit mode without changing the saved schedule.
function cancelMaintenanceScheduleEdit() {
  editingMaintenanceScheduleId = "";
  document.getElementById("maintenanceScheduleForm").reset();
  updateScheduleIntervalFields();
  updateMaintenanceScheduleVehicleOptions();
  document.getElementById("maintenanceScheduleSubmit").textContent = "＋ Add schedule";
  document.getElementById("cancelScheduleEdit").classList.add("hidden");
  document.getElementById("scheduleFormHint").textContent = "";
}
function escId(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, "");
}
// Return station names for asset, report and feedback dropdowns.
function stationOptions(selected = "", includePrompt = false) {
  const opts = state.stations.map((name) => `<option ${name === selected ? "selected" : ""}>${esc(name)}</option>`).join("");
  const legacy = selected && !state.stations.includes(selected) ? `<option selected>${esc(selected)}</option>` : "";
  return (includePrompt ? '<option value="" disabled selected>Choose station or office</option>' : "") + legacy + opts;
}
function stationLoginName(name) {
  if (/^central office$/i.test(name)) return "central";
  const n = name.match(/^station\s*0*(\d+)$/i);
  return n ? "station" + n[1].padStart(2, "0") : name.toLowerCase().replace(/[^a-z0-9]/g, "");
}
// Fill the station picker and remember the choice while the table refreshes.
function renderFleetStationFilter(vehicles) {
  const filter = document.getElementById("fleetStationFilter");
  const previous = filter.value;
  const names = role === "admin"
    ? [...new Set([...state.stations, ...vehicles.map((vehicle) => vehicle.station || "Unassigned")])]
    : [];
  filter.innerHTML = '<option value="">All stations</option>' + names.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
  // If a station was removed, show the whole fleet again instead of a stale choice.
  filter.value = names.includes(previous) ? previous : "";
  return filter.value;
}
// Draw the same clear line icon everywhere instead of emoji that vary by device.
function vehicleIcon(type) {
  const shape = type === "Motorcycle"
    ? '<circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5 9 11h6l3.5 5.5M15 11l-1.5-4H17M9 11 7.5 9H5M9 11l3 5.5"/>'
    : '<path d="M3 16v-4l2-1 2-5h10l2 5 2 1v4zM5 11h14M6 13.5h2m8 0h2M5 16v2.5h2.5V16m9 0v2.5H19V16"/>';
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;
}
// Fourteen blocks in a half circle; blue blocks show the share of units ready for duty.
function renderReadinessGauge(ready, notReady) {
  const total = ready + notReady, blocks = 14;
  const filled = total ? (ready / total) * blocks : 0;
  const point = (radius, degrees) => {
    const turn = (degrees * Math.PI) / 180;
    return `${(150 - radius * Math.cos(turn)).toFixed(1)} ${(150 - radius * Math.sin(turn)).toFixed(1)}`;
  };
  document.getElementById("readyGauge").innerHTML = Array.from({ length: blocks }, (_, i) => {
    const start = (i * 180) / blocks + 2.6, end = ((i + 1) * 180) / blocks - 2.6;
    const kind = filled >= i + 1 ? " on" : filled > i ? " part" : "";
    return `<path class="gauge-seg${kind}" d="M${point(138, start)} A138 138 0 0 1 ${point(138, end)} L${point(92, end - 0.8)} L${point(92, start + 0.8)} Z"/>`;
  }).join("");
  const share = (n) => (total ? `${Math.round((n / total) * 100)}%` : "—");
  document.getElementById("readyShare").textContent = share(ready);
  document.getElementById("notReadyShare").textContent = share(notReady);
}
// One bar per month of logged repair cost, ending with the current month.
let selectedCostMonth = "";
function renderCostChart(repairs) {
  const chart = document.getElementById("costChart");
  const count = Number(document.getElementById("costPeriod").value);
  const today = new Date();
  const months = Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth() - (count - 1 - i), 1);
    const key = localDateValue(date).slice(0, 7);
    const logged = repairs.filter((r) => String(r.date || "").startsWith(key));
    return { date, key, reports: logged.length, cost: logged.reduce((sum, r) => sum + Number(r.cost || 0), 0) };
  });
  document.getElementById("spendMonth").textContent = money(months[count - 1].cost);
  if (!months.some((m) => m.reports)) {
    chart.innerHTML = '<p class="cost-empty">No repairs logged in this period.</p>';
    return;
  }
  if (!months.some((m) => m.key === selectedCostMonth)) selectedCostMonth = months.reduce((top, m) => (m.cost >= top.cost ? m : top)).key;
  // Round the scale up to a tidy step so the labels are easy to read.
  const highest = Math.max(...months.map((m) => m.cost), 1);
  const unit = 10 ** Math.floor(Math.log10(highest / 4));
  const step = unit * [1, 2, 2.5, 5, 10].find((n) => n * unit * 4 >= highest);
  const compact = (n) => "₱" + n.toLocaleString("en-PH", { notation: "compact", maximumFractionDigits: 1 });
  const ticks = [0, 1, 2, 3, 4].map((i) => `<div class="cost-tick" aria-hidden="true" style="bottom:calc(32px + (100% - 32px) * ${i / 4})"><span>${compact(step * i)}</span></div>`).join("");
  chart.innerHTML = ticks + months.map((m, i) => {
    const height = (m.cost / (step * 4)) * 100;
    const name = m.date.toLocaleDateString("en-PH", { month: "long", year: "numeric" });
    const side = i < count / 3 ? " tip-right" : i >= count - 2 ? " tip-left" : "";
    return `<button type="button" class="cost-col${side}${m.key === selectedCostMonth ? " active" : ""}" data-cost-month="${m.key}" aria-label="${name}: ${money(m.cost)} in ${m.reports} repair report(s)"><span class="cost-track"></span><span class="cost-bar" style="height:${height}%"></span><span class="cost-tip" style="bottom:calc(${Math.min(height, 68)}% + 14px)"><b>${name}</b><span>Repair reports <b>${m.reports}</b></span><span>Repair cost <b>${money(m.cost)}</b></span></span><span class="cost-month">${m.date.toLocaleDateString("en-PH", { month: "short" })}</span></button>`;
  }).join("");
}
function selectCostMonth(event) {
  const column = event.target.closest(".cost-col");
  if (!column) return;
  selectedCostMonth = column.dataset.costMonth;
  document.querySelectorAll(".cost-col").forEach((c) => c.classList.toggle("active", c === column));
}
function render() {
  let q = (document.getElementById("searchInput")?.value || "").toLowerCase(),
    tf = document.getElementById("typeFilter")?.value || "all",
    sf = document.getElementById("statusFilter")?.value || "all",
    repairPeriod = document.getElementById("repairPeriodFilter")?.value || "ytd";
  let scoped = state.vehicles.filter(
    (v) =>
      role === "admin" ||
      (station &&
        String(v.station || "").toLowerCase() === station.toLowerCase()),
  );
  const selectedFleetStation = renderFleetStationFilter(scoped);
  let live = scoped.filter((v) => v.status !== "Disposed");
  let watch = live.filter(inWatch);
  const registeredVehicles = scoped.filter((v) => v.type === "Vehicle");
  const registeredMotorcycles = scoped.filter((v) => v.type === "Motorcycle");
  const registeredTotal = registeredVehicles.length + registeredMotorcycles.length;
  document.getElementById("vehicleRegisterCount").innerHTML = `<b>${registeredVehicles.length}</b> registered`;
  document.getElementById("motorcycleRegisterCount").innerHTML = `<b>${registeredMotorcycles.length}</b> registered`;
  document.getElementById("vehicleMixBar").style.width = `${registeredTotal ? registeredVehicles.length / registeredTotal * 100 : 0}%`;
  document.getElementById("motorcycleMixBar").style.width = `${registeredTotal ? registeredMotorcycles.length / registeredTotal * 100 : 0}%`;
  document.getElementById("registerSummaryNote").textContent = registeredTotal ? `${registeredTotal} asset record(s) entered · ${live.length} active · ${scoped.length - live.length} disposed.` : "No fleet records have been entered yet.";
  document.getElementById("vehCount").textContent = live.filter(
    (v) => v.type === "Vehicle",
  ).length;
  document.getElementById("motoCount").textContent = live.filter(
    (v) => v.type === "Motorcycle",
  ).length;
  document.getElementById("watchCount").textContent = watch.length;
  // Readiness counts active units only: anything marked Unserviceable is not ready for duty.
  const notReady = live.filter((v) => v.status === "Maintenance").length;
  const ready = live.length - notReady;
  document.getElementById("readyPercent").textContent = live.length ? `${Math.round((ready / live.length) * 100)}%` : "—";
  document.getElementById("readyCount").textContent = ready;
  document.getElementById("notReadyCount").textContent = notReady;
  renderReadinessGauge(ready, notReady);
  const readyOfType = (type) => live.filter((v) => v.type === type && v.status !== "Maintenance").length;
  document.getElementById("vehReady").textContent = readyOfType("Vehicle");
  document.getElementById("motoReady").textContent = readyOfType("Motorcycle");
  let scopedIds = new Set(scoped.map((v) => v.id));
  let total = state.repairs
    .filter(
      (r) =>
        scopedIds.has(r.vehicleId) &&
        new Date(r.date).getFullYear() === new Date().getFullYear(),
    )
    .reduce((a, r) => a + Number(r.cost || 0), 0);
  document.getElementById("spendCount").textContent = money(total);
  renderCostChart(state.repairs.filter((r) => scopedIds.has(r.vehicleId)));
  document.getElementById("planBadge").textContent = watch.length;
  document.getElementById("planBadge").classList.toggle("has-count", watch.length > 0);
  let list = scoped.filter(
    (v) =>
      (!selectedFleetStation || (v.station || "Unassigned") === selectedFleetStation) &&
      (tf === "all" || v.type === tf) &&
      (sf === "all" || v.status === sf) &&
      [v.name, v.plate, v.station, v.make, v.model]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );
  if (currentNav === "planning") list = list.filter(inWatch);
  if (currentNav === "repairs")
    list = list.filter((v) => state.repairs.some((r) => r.vehicleId === v.id));
  document.getElementById("fleetBody").innerHTML = list.length
    ? list
        .map((v) => {
          let left = lifeLeft(v),
            status = `<span class="tag ${v.status === "Disposed" ? "neutral" : v.status === "Maintenance" ? "warn" : "good"}">${esc(repairVehicleStatusLabel(v.status || "Active", v.repairStage))}</span>`;
          let life =
            left == null
              ? "—"
              : left <= 0
                ? '<span class="tag bad">Life exceeded</span>'
                : left <= 1
                  ? '<span class="tag warn">' +
                    left.toFixed(1) +
                    " yr left</span>"
                  : left.toFixed(1) + " yrs";
          let spend = repairSpend(v.id, repairPeriod);
          const lastReport = state.repairs.filter((r) => r.vehicleId === v.id).sort((a, b) => b.date.localeCompare(a.date))[0];
          const lastReportDate = lastReport?.date ? new Date(lastReport.date + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" }) : "No reports";
          return `<tr><td><div class="unit"><span class="unit-icon" title="${esc(v.type)}">${vehicleIcon(v.type)}</span><div><b>${esc(v.name || v.make + " " + v.model)}</b><small>${esc(v.plate || "No plate")} · ${esc(v.make || "")} ${esc(v.model || "")}</small></div></div></td><td data-label="Type">${esc(v.type)}</td><td data-label="Station">${esc(v.station || "—")}</td><td data-label="Acquired">${v.acquired ? new Date(v.acquired + "T00:00:00").toLocaleDateString("en-PH", { month: "short", year: "numeric" }) : "—"}</td><td data-label="Useful life">${life}</td><td class="cost" data-label="Repairs">${money(spend)}${v.replacementCost && spend / Number(v.replacementCost) >= 0.75 ? '<div><span class="tag ' + (spend / Number(v.replacementCost) >= 1 ? "bad" : "warn") + '">' + Math.round((spend / Number(v.replacementCost)) * 100) + "% of new</span></div>" : ""}</td><td data-label="Last report" title="${esc(lastReport?.description || "")}">${lastReport ? `<b>${esc(lastReportDate)}</b><small class="last-report-detail">${esc(lastReport.category || "Maintenance")} · ${esc(lastReport.description || "")}</small>` : "—"}</td><td data-label="Status">${status}</td><td><button class="btn secondary row-view" aria-label="View ${esc(v.name || v.plate || v.make + " " + v.model)}" onclick="showDetail('${escId(v.id)}')">View</button></td></tr>`;
        })
        .join("")
    : `<tr><td colspan="9" class="empty">${state.vehicles.length ? "No assets match your search." : "Your asset register is ready. Add an acquisition or donation to begin tracking fleet history."}</td></tr>`;
  document.getElementById("recordCount").textContent = state.vehicles.length
    ? `Showing ${list.length} of ${state.vehicles.length} asset records`
    : "No asset records have been entered yet";
  let alerts = watch
    .slice(0, 4)
    .map(
      (v) =>
        `<div class="alert-row"><div class="alert-mark ${lifeLeft(v) <= 0 ? "red" : "amber"}">!</div><div class="alert-copy"><b>${esc(v.name || v.plate || v.make + " " + v.model)}</b><small>${lifeLeft(v) <= 1 ? "Useful life " + (lifeLeft(v) <= 0 ? "exceeded" : "ending soon") : Math.round(ratio(v) * 100) + "% of replacement value spent on repairs this year"}</small></div><span class="alert-cost">${money(yrSpend(v.id))}</span><button type="button" class="btn secondary alert-view" onclick="viewVehicleFromAlert('${escId(v.id)}')">View</button></div>`,
    );
  if (!alerts.length)
    alerts = [
      '<div class="empty" style="padding:18px 8px">No asset alerts yet. Add records with acquisition date, useful life, and replacement cost to enable warnings.</div>',
    ];
  document.getElementById("alertList").innerHTML = alerts.join("");
  renderStationReports();
  renderPredictiveMaintenance();
  renderMaintenanceSchedule();
  renderSelectedStationDetails();
  renderAdminNotifications();
  renderStationInbox();
  renderAdminChat();
  renderStationCars();
  renderStationReportHistory();
  updateNotificationBell(watch.length);
  if (currentNav === "repairs")
    document.getElementById("tableTitle").textContent =
      "Repair and maintenance history";
  else if (currentNav === "planning")
    document.getElementById("tableTitle").textContent =
      "Replacement planning watchlist";
  else document.getElementById("tableTitle").textContent = "Fleet inventory";
  // The inventory page already has this title at the top, so its search box goes here instead.
  document.getElementById("tableTitle").classList.toggle("hidden", currentNav === "vehicles");
}
// Draw only this station's cars, with report age and status filters.
function renderStationCars() {
  const all = state.vehicles.filter((v) => role === "station" && String(v.station || "").toLowerCase() === String(station || "").toLowerCase());
  const search = (document.getElementById("stationCarSearch")?.value || "").toLowerCase();
  const filter = document.querySelector("[data-car-filter].active")?.dataset.carFilter || "all";
  const ageDays = (v) => { const last = state.repairs.filter((r) => r.vehicleId === v.id).sort((a,b) => b.date.localeCompare(a.date))[0]; return last ? Math.floor((Date.now() - new Date(last.date + "T00:00:00")) / 86400000) : null; };
  const overdue = all.filter((v) => ageDays(v) === null || ageDays(v) >= 30).length;
  const notice = document.getElementById("stationOverdueNotice");
  if (notice) { notice.classList.toggle("ok", overdue === 0); notice.textContent = overdue ? `${overdue} vehicle(s) have no repair report in the last 30+ days. Please submit.` : "All vehicles have a recent repair report."; }
  const list = all.filter((v) => {
    const age = ageDays(v), matchSearch = [v.name,v.plate,v.make,v.model].join(" ").toLowerCase().includes(search);
    return matchSearch && (filter === "all" || (filter === "overdue" && (age === null || age >= 30)) || (filter === "repair" && v.status === "Maintenance"));
  });
  document.getElementById("stationCarList").innerHTML = list.length ? list.map((v) => {
    const age = ageDays(v), reports = state.repairs.filter((r) => r.vehicleId === v.id), total = reports.reduce((s,r) => s + Number(r.cost || 0), 0);
    const serviceability = repairVehicleStatusLabel(v.status || "Active", v.repairStage);
    const dueText = age === null || age >= 30 ? `Overdue ${age === null ? "30+" : age}d` : `OK ${30-age}d`;
    const status = v.status === "Disposed" || v.status === "Maintenance" ? serviceability : `${serviceability} · ${dueText}`;
    const cls = v.status === "Maintenance" ? "repair" : v.status !== "Disposed" && (age === null || age >= 30) ? "overdue" : "";
    const last = reports.sort((a,b) => b.date.localeCompare(a.date))[0];
    const reportDate = last ? new Date(last.date + "T00:00:00").toLocaleDateString() : "No report yet";
    return `<article class="station-car-card"><div><div class="station-car-title">${esc(v.plate || "No plate")} · ${esc(v.make || "")} ${esc(v.model || v.name || "Vehicle")}</div><div class="station-car-meta">Last report: ${esc(reportDate)}${age === null ? "" : ` · ${age} days ago`} · ${reports.length} report(s) · ${money(total)}</div></div><span class="station-car-status ${cls}">${esc(status)}</span><div class="station-car-actions"><button class="btn secondary" onclick="addRepair('${escId(v.id)}')">＋ Log repair</button></div></article>`;
  }).join("") : '<div class="empty">No station vehicles match this filter.</div>';
}
// Compare calendar dates so report dates do not shift when converted to UTC.
function stationHistoryDateRange(period, today = new Date()) {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1);
  // Weeks start on Monday.
  const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - (day.getDay() + 6) % 7);
  const previousMonday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7);
  const month = new Date(day.getFullYear(), day.getMonth(), 1);
  const previousMonth = new Date(day.getFullYear(), day.getMonth() - 1, 1);
  const year = new Date(day.getFullYear(), 0, 1);
  const ranges = {
    today: [day, tomorrow],
    yesterday: [yesterday, day],
    "this-week": [monday, tomorrow],
    "last-week": [previousMonday, monday],
    "this-month": [month, tomorrow],
    "last-month": [previousMonth, month],
    "this-year": [year, tomorrow],
  };
  return ranges[period]?.map(localDateValue) || null;
}

// Show the signed-in station's maintenance report history, newest first.
function renderStationReportHistory() {
  const select = document.getElementById("reportCarSelect");
  const rows = document.getElementById("stationReportHistory");
  const summary = document.getElementById("stationHistorySummary");
  const requestsBox = document.getElementById("stationReportRequests");
  const dateFilter = document.getElementById("stationHistoryDateFilter");
  if (!select || !rows || !summary || !dateFilter) return;
  const cars = state.vehicles.filter((v) => role === "station" && String(v.station || "").toLowerCase() === String(station || "").toLowerCase());
  const selectedCar = select.value;
  select.innerHTML = cars.map((v) => `<option value="${esc(v.id)}">${esc(v.plate || "No plate")} · ${esc(v.make || "")} ${esc(v.model || v.name || "Vehicle")}</option>`).join("");
  if (cars.some((car) => car.id === selectedCar)) select.value = selectedCar;
  // Requests are visible only to the station they were sent to.
  if (requestsBox) {
    const pending = state.reportRequests
      .filter((request) => request.station === station && request.status === "pending")
      .sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)));
    requestsBox.classList.toggle("hidden", role !== "station" || pending.length === 0);
    requestsBox.innerHTML = pending.map((request) => {
      const requestedDate = new Date(request.requestedAt).toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" });
      return `<article id="station-request-${esc(request.id)}" tabindex="-1" class="station-request-card"><div><b>Maintenance report requested</b><small>Requested ${esc(requestedDate)}</small><p class="report-request-instructions">${esc(reportRequestInstructions(request))}</p></div><button class="btn primary" onclick="startReportForRequest('${escId(request.id)}')" ${cars.length ? "" : "disabled"}>Start report</button></article>`;
    }).join("");
  }
  const ids = new Set(cars.map((v) => v.id));
  const history = state.repairs
    .filter((repair) => ids.has(repair.vehicleId))
    // If dates and timestamps tie, the most recently added row goes first.
    .reverse()
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) ||
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  const total = history.length;
  const range = stationHistoryDateRange(dateFilter.value);
  const visible = range ? history.filter((report) => report.date >= range[0] && report.date < range[1]) : history;
  summary.textContent = range
    ? `Showing ${visible.length} of ${total} report(s)`
    : `${total} submitted report(s)`;
  rows.innerHTML = visible.length ? visible.map((repair) => {
    const vehicle = cars.find((item) => item.id === repair.vehicleId);
    return `<div class="current-report-row"><span><b>${esc(vehicle?.plate || vehicle?.name || "Vehicle")} · ${esc(repair.category || "Maintenance")}</b><small>${esc(repair.date || "Date not recorded")} · ${esc(repair.description || "No description")}</small></span><span>${money(repair.cost)}<small>${esc(repair.odometer || "—")} km</small><button type="button" class="btn secondary report-detail-button" onclick="showStationReportDetails('${escId(repair.id)}')">View details</button></span></div>`;
  }).join("") : range && total
    ? '<div class="empty">No reports match this date range.</div>'
    : '<div class="empty">No maintenance reports have been submitted for this station yet.</div>';
}
// Report owners can follow a feedback link even if the vehicle was transferred later.
function maintenanceReportForViewer(reportId) {
  const report = state.repairs.find((item) => item.id === reportId);
  const vehicle = report && state.vehicles.find((item) => item.id === report.vehicleId);
  if (!report || !vehicle) return null;
  const matchesStation = (name) => Boolean(station && name && String(name).toLowerCase() === String(station).toLowerCase());
  const submittedHere = report.submittedByRole === "station" && matchesStation(report.submittedByStation);
  if (role === "admin" || (role === "station" && (matchesStation(vehicle.station) || submittedHere))) return { report, vehicle };
  return null;
}

function reportFeedbackRecipient(report, vehicle) {
  // A station's own report goes back to that station, even after an asset transfer.
  const recipient = (report.submittedByRole === "station" && report.submittedByStation) || vehicle.station;
  return state.stations.includes(recipient) ? recipient : "";
}

function feedbackForReport(reportId) {
  return state.feedback.filter((item) => item.reportId === reportId && (role === "admin" || item.station === station));
}

function renderReportFeedbackHistory(reportId) {
  const panel = document.getElementById("reportFeedbackHistory");
  const messages = feedbackForReport(reportId);
  panel.classList.toggle("hidden", messages.length === 0);
  panel.querySelector("ul").innerHTML = messages.map((item) => {
    const sentAt = new Date(item.createdAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
    return `<li><small>${esc(role === "admin" ? item.station : "Fleet Administrator")} · ${esc(sentAt)}</small><p>${esc(item.message)}</p></li>`;
  }).join("");
}

function wireReportFeedbackForm(reportId, recipient) {
  const form = document.getElementById("reportFeedbackForm");
  const input = document.getElementById("reportFeedbackText");
  const toggle = document.getElementById("reportFeedbackToggle");
  toggle.addEventListener("click", () => {
    const opening = form.classList.contains("hidden");
    form.classList.toggle("hidden", !opening);
    toggle.setAttribute("aria-expanded", String(opening));
    if (opening) input.focus();
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (role !== "admin" || !form.isConnected) return;
    const details = maintenanceReportForViewer(reportId);
    if (!details || reportFeedbackRecipient(details.report, details.vehicle) !== recipient) {
      return toast("The report or its station changed. Reopen the report before sending feedback.");
    }
    const message = input.value.trim();
    if (!message || message.length > 2000) {
      input.setCustomValidity(message ? "Keep feedback within 2,000 characters." : "Write feedback before sending.");
      input.reportValidity();
      return;
    }
    const createdAt = new Date().toISOString();
    state.feedback.push({ id: crypto.randomUUID(), reportId, station: recipient, message, createdAt, date: createdAt.slice(0, 10), readAt: null, adminSeenAt: null });
    save();
    renderReportFeedbackHistory(reportId);
    form.reset();
    form.classList.add("hidden");
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus();
    toast(`Feedback sent to ${recipient}.`);
  });
}

function reportFeedbackLink(reportId) {
  if (!reportId) return "";
  return maintenanceReportForViewer(reportId)
    ? `<button type="button" class="btn secondary report-feedback-link" onclick="showStationReportDetails('${escId(reportId)}')">View maintenance report</button>`
    : "";
}

// Show a report and its linked messages together.
function showStationReportDetails(reportId) {
  const details = maintenanceReportForViewer(reportId);
  if (!details) return toast("That report is not available.");
  const { report, vehicle } = details;
  const now = new Date().toISOString();
  const unreadFeedback = role === "station" ? feedbackForReport(reportId).filter((item) => !item.readAt) : [];
  const reviewReport = role === "admin" && report.submittedByRole === "station" && !report.adminReadAt;
  if (reviewReport) report.adminReadAt = now;
  unreadFeedback.forEach((item) => { item.readAt = now; });
  if (reviewReport || unreadFeedback.length) save();
  const recipient = role === "admin" ? reportFeedbackRecipient(report, vehicle) : "";
  const feedbackToggle = recipient
    ? '<button id="reportFeedbackToggle" type="button" class="btn secondary" aria-controls="reportFeedbackForm" aria-expanded="false">Send feedback</button>'
    : "";
  const feedbackForm = recipient
    ? `<form id="reportFeedbackForm" class="repair-detail-section report-feedback-form hidden">
        <div class="field"><label for="reportFeedbackText">Feedback to ${esc(recipient)}</label><textarea id="reportFeedbackText" rows="3" required maxlength="2000" placeholder="Write about this report…"></textarea></div>
        <button type="submit" class="btn primary">Send feedback</button>
      </form>`
    : "";
  const fundingCard = report.funding ? `<div class="detail-card"><small>Funding source</small><b>${esc(report.funding)}</b></div>` : "";
  const feedbackHistory = '<section id="reportFeedbackHistory" class="repair-detail-section report-feedback-history hidden" aria-labelledby="reportFeedbackTitle"><b id="reportFeedbackTitle">Report feedback</b><ul></ul></section>';
  const reportDate = report.date
    ? new Date(report.date + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "long", year: "numeric" })
    : "Not recorded";
  // Only display common raster image data URLs saved from the receipt/photo input.
  const photoUrl = typeof report.photo === "string" && /^(?:data:image\/(?:jpeg|png|webp|gif);base64,|\/api\/photos\/)/i.test(report.photo)
    ? esc(report.photo)
    : "";
  const photoSection = photoUrl
    ? `<div class="repair-detail-section"><b>Receipt / work order photo</b><img class="repair-detail-photo" src="${photoUrl}" alt="Receipt or work order attached to this report"></div>`
    : `<div class="repair-detail-section"><b>Receipt / work order photo</b><p>${report.photo ? "An attachment is saved, but this image type cannot be previewed here." : "No photo attached."}</p></div>`;
  const damageLabels = Array.isArray(report.damageFindings) ? report.damageFindings.map((item) => String(item.label)) : [];
  const damageSection = typeof report.damagePhoto === "string" && /^(?:data:image\/jpeg;base64,|\/api\/photos\/)/i.test(report.damagePhoto)
    ? `<div class="repair-detail-section"><b>AI damage check</b><p>${damageLabels.length ? "Confirmed by staff: " + esc(damageSummary(damageLabels)) : "No AI findings confirmed"}</p><img class="repair-detail-photo" src="${esc(report.damagePhoto)}" alt="Vehicle photo with confirmed damage marked"></div>`
    : "";
  modal(
    "Maintenance report details",
    `${esc(vehicle.plate || "No plate")} · ${esc(vehicle.make || "")} ${esc(vehicle.model || vehicle.name || "Vehicle")}`,
    `<div class="form"><div class="detail-cards"><div class="detail-card"><small>Report date</small><b>${esc(reportDate)}</b></div><div class="detail-card"><small>Category</small><b>${esc(report.category || "Maintenance")}</b></div><div class="detail-card"><small>Repair cost</small><b>${money(report.cost)}</b></div><div class="detail-card"><small>Odometer</small><b>${esc(report.odometer || "—")} km</b></div>${fundingCard}<div class="detail-card"><small>Days out of service</small><b>${esc(report.days || "0")} day(s)</b></div><div class="detail-card"><small>Vehicle status at submission</small><b>${esc(repairVehicleStatusLabel(report.vehicleStatus, report.repairStage))}</b></div></div><div class="repair-detail-section"><b>Description</b><p>${esc(report.description || "No description recorded.")}</p></div><div class="repair-detail-section"><b>Service provider / reference</b><p>${esc(report.provider || "Not recorded")}</p></div>${damageSection}${photoSection}${feedbackHistory}${feedbackForm}<div class="form-actions report-detail-export">${feedbackToggle}<div class="report-export">${reportFormatPicker()}<button type="button" class="btn secondary" onclick="downloadMaintenanceReport('${escId(report.id)}', this)">Download report</button></div><button type="button" class="btn primary" onclick="closeModal()">Close</button></div></div>`,
  );
  renderReportFeedbackHistory(reportId);
  if (recipient) wireReportFeedbackForm(reportId, recipient);
}
// Export a saved maintenance report visible to the current user.
function downloadMaintenanceReport(reportId, button) {
  const details = maintenanceReportForViewer(reportId);
  if (!details) return toast("That report is not available.");
  const { report, vehicle } = details;
  const submittedBy = report.submittedByRole === "station"
    ? `Station staff${report.submittedByStation ? ` · ${report.submittedByStation}` : ""}`
    : report.submittedByRole === "admin" ? "Administrator" : "Not recorded";
  const fields = [
    ["Vehicle", vehicle.name || vehicle.make || "Vehicle"],
    ["Plate / asset number", vehicle.plate || "Not recorded"],
    ["Station / office", vehicle.station || "Not recorded"],
    ["Report date", report.date || "Not recorded"],
    ["Category", report.category || "Maintenance"],
    ["Repair cost", money(report.cost)],
    ["Odometer", report.odometer ? `${report.odometer} km` : "Not recorded"],
    ...(report.funding ? [["Funding source", report.funding]] : []),
    ["Days out of service", String(report.days || 0)],
    ["Vehicle status at submission", repairVehicleStatusLabel(report.vehicleStatus, report.repairStage)],
    ["Service provider / reference", report.provider || "Not recorded"],
    ["Submitted by", submittedBy],
    ...(Array.isArray(report.damageFindings) ? [["AI damage check", damageSummary(report.damageFindings.map((item) => String(item.label))) || "No AI findings confirmed"]] : []),
    ["Receipt / work order photo", report.photo ? "Available in Fleetwise" : "No photo attached"],
  ];
  const description = report.description || "No description recorded.";
  const notes = ["Description", ...description.split(/\r?\n/)];
  const body = [
    "FLEETWISE MAINTENANCE REPORT",
    "============================",
    ...fields.map(([field, value]) => `${field}: ${value}`),
    "",
    "Description:",
    description,
  ].join("\r\n");
  const safeName = String(vehicle.plate || vehicle.name || "vehicle").replace(/[^a-z0-9_-]+/gi, "-");
  const safeDate = String(report.date || localDateValue()).replace(/[^0-9-]/g, "");
  return exportReport({
    title: "Maintenance report",
    subtitle: fields[0][1] + (vehicle.plate ? ` · ${vehicle.plate}` : ""),
    headers: ["Field", "Value"],
    summary: fields,
    notes,
    body,
  }, `Fleetwise-maintenance-${safeName}-${safeDate}`, button);
}

// Copy a station's login username so an admin can share it.
function copyStationLogin(index) {
  if (role !== "admin") return;
  const name = state.stations[index];
  if (!name) return;
  const text = stationLoginName(name);
  const done = () => toast(`Copied login name: ${text}`);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => toast("Copy failed. Login name: " + text));
  else toast("Copy not supported here. Login name: " + text);
}
function reportStationNames() {
  return [...new Set([...state.stations, ...state.vehicles.map((vehicle) => vehicle.station || "Unassigned")])];
}

// Admins get an organization-wide station report; station accounts see only their feedback.
// Show a generated report as totals and a station table; downloads still use the saved text.
function reportCard(report, reportIndex, open) {
  const [type, ...scope] = String(report.title).split(" · ");
  const monthKey = /^\d{4}-\d{2}$/.test(scope.at(-1) || "") ? scope.pop() : "";
  const month = monthKey ? new Date(monthKey + "-01T00:00:00").toLocaleDateString("en-PH", { month: "long", year: "numeric" }) : "";
  const rows = Array.isArray(report.summary) ? report.summary : [];
  const amount = (value) => Number(String(value).replace(/[^\d.]/g, "")) || 0;
  const total = (column) => rows.reduce((sum, row) => sum + amount(row[column]), 0);
  const tile = (label, value) => `<div><small>${label}</small><b>${value}</b></div>`;
  const status = (row) => amount(row[5]) ? ["warn", "For review"] : amount(row[2]) ? ["good", "Reported"] : ["none", "No repairs"];
  // "No repair reports" already appears as a status in the table.
  const notes = (Array.isArray(report.notes) ? report.notes : []).filter((note) => !note.includes("no repair reports were recorded"));
  const body = rows.length
    ? `<div class="report-tiles">${tile("Repair spend", money(total(3)))}${tile("Repair reports", total(2))}${tile("Downtime days", total(4))}${tile("Flagged units", total(5))}</div>
      <div class="report-table"><table><thead><tr><th>Station</th><th>Units</th><th>Reports</th><th>Repair spend</th><th>Downtime</th><th>Flagged</th><th>Status</th></tr></thead><tbody>${rows.map((row) => {
        const [tone, label] = status(row);
        return `<tr><td><b>${esc(row[0])}</b></td><td data-label="Units">${esc(row[1])}</td><td data-label="Reports">${esc(row[2])}</td><td data-label="Repair spend">${esc(row[3])}</td><td data-label="Downtime">${esc(row[4])} day(s)</td><td data-label="Flagged">${esc(row[5])}</td><td data-label="Status"><span class="report-status ${tone}">${label}</span></td></tr>`;
      }).join("")}</tbody></table></div>${notes.length ? `<ul class="report-notes">${notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>` : ""}`
    : `<pre>${esc(report.body)}</pre>`;
  return `<article class="generated-report"><details ${open ? "open" : ""}>
      <summary><span class="report-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5m-5 4h5"/></svg></span><span class="report-title"><b>${esc(type)}</b><small>${esc([...scope, month].filter(Boolean).join(" · "))}</small></span><small class="report-date">${esc(report.createdAt)}</small><svg class="report-chevron" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 7.5 5 5 5-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></summary>
      ${body}
      <div class="generated-report-actions report-export">
        ${reportFormatPicker()}
        <button type="button" class="btn report-download" onclick="downloadReport(${reportIndex}, this)">Download</button>
        <button type="button" class="btn danger" onclick="deleteGeneratedReport(${reportIndex})">Delete report</button>
      </div>
    </details></article>`;
}
function renderStationReports() {
  const names = reportStationNames();
  renderStationManager();
  const reportSelector = document.getElementById("reportTargetStation");
  if (reportSelector) {
    const selected = reportSelector.value;
    reportSelector.innerHTML = role === "admin" ? '<option value="">All stations</option>' + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("") : "";
    reportSelector.value = names.includes(selected) ? selected : "";
  }
  const reportList = document.getElementById("stationReportList");
  if (reportList) reportList.innerHTML = role !== "admin" ? "" : names.map((name, detailIndex) => {
    const units = state.vehicles.filter((v) => (v.station || "Unassigned") === name);
    const ids = new Set(units.map((v) => v.id));
    const reports = state.repairs.filter((r) => ids.has(r.vehicleId)).sort((a, b) => b.date.localeCompare(a.date));
    const spend = reports.reduce((sum, r) => sum + Number(r.cost || 0), 0);
    const odometerStats = units.map((vehicle) => odometerDistance(vehicle.id));
    const distanceStats = odometerStats.filter((stats) => stats.readingCount > 1);
    const distanceSummary = distanceStats.length
      ? formatDistance(distanceStats.reduce((sum, stats) => sum + stats.traveled, 0))
      : "Not recorded";
    const hasActiveVehicle = units.some((vehicle) => vehicle.status !== "Disposed");
    const unreadReportCount = reports.filter((report) => report.submittedByRole === "station" && !report.adminReadAt).length;
    const unreadMessageCount = state.feedback.filter((message) => message.station === name && !message.readAt).length;
    const unreadReplyCount = unreadStationReplies(name).length;
    const stationIndex = state.stations.indexOf(name);
    const pendingRequests = state.reportRequests.filter((request) => request.station === name && request.status === "pending");
    const latestRequest = state.reportRequests
      .filter((request) => request.station === name)
      .sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)))[0];
    const requestStatus = pendingRequests.length
      ? `<span class="request-state pending">${pendingRequests.length} pending report request(s)</span>`
      : latestRequest?.status === "complete"
        ? `<span class="request-state complete">Last request completed · ${new Date(latestRequest.completedAt).toLocaleDateString("en-PH")}</span>`
        : latestRequest?.status === "cancelled"
          ? `<span class="request-state muted-note">Last request cancelled · ${new Date(latestRequest.cancelledAt).toLocaleDateString("en-PH")}</span>`
          : "";
    const requestButton = stationIndex >= 0
      ? `<button class="btn secondary" onclick="requestStationReport(${stationIndex})" ${hasActiveVehicle ? "" : "disabled title=\"Assign an active vehicle before requesting a report\""}>${pendingRequests.length ? "Request another report" : "Request report"}</button>`
      : "";
    const unreadStatus = unreadReportCount || unreadMessageCount || unreadReplyCount
      ? `<small class="station-unread-indicator">${[[unreadReportCount, "unread report(s)"], [unreadMessageCount, "unread by station"], [unreadReplyCount, "unread reply(s)"]].filter(([count]) => count).map(([count, label]) => `${count} ${label}`).join(" · ")}</small>`
      : "";
    const canDelete = stationIndex >= 0;
    const hasPassword = state.stationsWithPassword?.includes(name);
    const loginLabel = canDelete ? stationLoginName(name) : "";
    return `<article class="station-tile" onclick="openStationTile(event, ${detailIndex})"><span class="station-tile-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5M8 9h.01M12 9h.01M16 9h.01M8 12h.01M12 12h.01M16 12h.01"/></svg></span><button type="button" class="station-tile-open" aria-label="Open ${esc(name)} details" onclick="openStationDetailsFromSummary(${detailIndex})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17 17 7M8 7h9v9"/></svg></button><div class="station-tile-body"><span class="station-tile-label">Station</span><button type="button" class="station-tile-name" onclick="openStationDetailsFromSummary(${detailIndex})">${esc(name)}</button><small class="station-tile-stats">${units.length} vehicle(s) · ${reports.length} report(s) · ${money(spend)}</small><small class="station-tile-stats">Distance: ${distanceSummary}</small>${unreadStatus}${requestStatus}</div><div class="station-tile-foot">${requestButton}<span class="station-tile-actions">${canDelete ? `<button type="button" class="station-tile-icon-btn danger" title="Delete ${esc(name)}" aria-label="Delete ${esc(name)}" onclick="deleteStation(${stationIndex})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button><button type="button" class="station-tile-icon-btn" title="Copy login name (${esc(loginLabel)})" aria-label="Copy login name for ${esc(name)}" onclick="copyStationLogin(${stationIndex})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg></button>${FleetwiseServer.online ? `<button type="button" class="station-tile-icon-btn ${hasPassword ? "password-set" : ""}" title="${hasPassword ? "Password set" : "Set password"}" aria-label="${hasPassword ? "Password set" : "Set password"} for ${esc(name)}" onclick="openStationPassword(${stationIndex})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></button>` : ""}` : ""}</span></div></article>`;
  }).join("") + '<button type="button" class="station-add-tile" onclick="openAddStation()"><span aria-hidden="true">+</span><b>Add station</b><small>Create a station and its login</small></button>';
  const feedbackList = document.getElementById("stationFeedbackList");
  if (feedbackList && role === "station") {
    // Combine admin feedback and open report requests into one station notification feed.
    const notifications = [
      ...state.feedback
        .filter((item) => item.station === station)
        .map((item) => ({ ...item, kind: "feedback", createdAt: item.createdAt || item.date })),
      ...state.reportRequests
        .filter((item) => item.station === station && item.status === "pending")
        .map((item) => ({ ...item, kind: "request", createdAt: item.requestedAt, message: reportRequestInstructions(item) })),
    ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    feedbackList.innerHTML = notifications.length ? notifications.map((item) => {
      const stamp = new Date(item.createdAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
      const title = item.kind === "request" ? "Maintenance report requested" : item.reportId ? "Maintenance report feedback" : "Message from Fleet Administrator";
      const action = item.kind === "request"
        ? `<button class="btn secondary" onclick="openRequestedReport('${escId(item.id)}')">Create report</button>`
        : `<button type="button" class="btn secondary" onclick="openStationMessage('${escId(item.id)}')">Open messages</button>`;
      return `<article class="notification-item ${item.readAt ? "" : "unread"}"><div class="notification-item-head"><b>${title}</b><small>${esc(stamp)}${item.readAt ? "" : " · New"}</small></div><p>${esc(item.message)}</p>${action}${reportFeedbackLink(item.reportId)}</article>`;
    }).join("") : '<div class="empty">No notifications from the administrator yet.</div>';
  }
  const reportBox = document.getElementById("generatedReports");
  if (reportBox) reportBox.innerHTML = state.generatedReports.slice().reverse().map((report, index) => {
    const reportIndex = state.generatedReports.length - index - 1;
    return reportCard(report, reportIndex, index === 0);
  }).join("") || '<div class="forecast-empty"><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5m-5 4h5"/></svg></span><b>No reports generated yet</b></div>';
}
// Open the station detail page from a station card in the report list.
function openStationTile(event, index) {
  // The card opens on ordinary clicks, while its own buttons keep their separate actions.
  if (event.target.closest("button")) return;
  openStationDetailsFromSummary(index);
}
function openStationDetailsFromSummary(index) {
  if (role !== "admin") return;
  const names = [...new Set([...state.stations, ...state.vehicles.map((vehicle) => vehicle.station || "Unassigned")])];
  openStationDetails(names[index]);
}
// Make station names in the manager list open their matching detail page.
function openStationReportDetails(stationIndex) {
  if (role !== "admin") return;
  openStationDetails(state.stations[stationIndex]);
}
// Switch the admin workspace to the selected station's own detail page.
function openStationDetails(name) {
  if (role !== "admin" || !name) return;
  selectedStationDetail = name;
  selectedStationFeature = "vehicles";
  nav("stationDetail");
}
// The station menu opens one feature at a time, like choosing a folder.
function setStationFeature(feature) {
  if (role !== "admin" || !selectedStationDetail || !["vehicles", "reports", "requests"].includes(feature)) return;
  selectedStationFeature = feature;
  render();
}
function renderStationFeatureMenu() {
  document.querySelectorAll("[data-station-feature]").forEach((button) => {
    const active = button.dataset.stationFeature === selectedStationFeature;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-station-section]").forEach((section) => {
    section.classList.toggle("hidden", section.dataset.stationSection !== selectedStationFeature);
  });
}
function messageSelectedStation() {
  if (role !== "admin" || !state.stations.includes(selectedStationDetail)) return;
  setAdminChatOpen(true, selectedStationDetail);
  document.getElementById("stationChatInput").focus({ preventScroll: true });
}

function isAdminChatOpen() {
  return !document.getElementById("adminChatPanel").classList.contains("hidden");
}

// Old conversations can still be read if a station has been removed.
function adminChatStations() {
  return [...new Set([...state.stations, ...state.feedback.map((message) => message.station).filter(Boolean)])];
}

function setAdminChatOpen(open, requestedStation) {
  if (role !== "admin") return;
  const panel = document.getElementById("adminChatPanel");
  const launcher = document.getElementById("adminChatToggle");
  panel.classList.toggle("hidden", !open);
  launcher.setAttribute("aria-expanded", String(open));
  if (!open) {
    launcher.focus({ preventScroll: true });
    return;
  }
  const stations = adminChatStations();
  adminChatStation = [requestedStation, adminChatStation, selectedStationDetail, stations[0]]
    .find((name) => stations.includes(name)) || "";
  markStationRepliesRead(adminChatStation);
  render();
  const history = document.getElementById("stationDetailsMessages");
  history.scrollTop = history.scrollHeight;
  document.getElementById("adminChatClose").focus({ preventScroll: true });
}

function renderAdminChat() {
  if (role !== "admin" || !isAdminChatOpen()) return;
  const stations = adminChatStations();
  if (!stations.includes(adminChatStation)) adminChatStation = stations[0] || "";
  const picker = document.getElementById("adminChatStation");
  const unreadByStation = new Map();
  unreadStationReplies().forEach(({ station }) => unreadByStation.set(station, (unreadByStation.get(station) || 0) + 1));
  const options = stations.map((name) => {
    const unread = unreadByStation.get(name);
    return `<option value="${esc(name)}">${esc(name)}${unread ? ` (${unread} unread)` : ""}</option>`;
  }).join("") || '<option value="">No stations available</option>';
  if (picker.innerHTML !== options) picker.innerHTML = options;
  picker.disabled = stations.length === 0;
  picker.value = adminChatStation;

  const history = document.getElementById("stationDetailsMessages");
  const form = document.getElementById("stationChatForm");
  const input = document.getElementById("stationChatInput");
  const previousStation = form.dataset.station;
  const changedStation = previousStation !== adminChatStation;
  if (changedStation) {
    if (previousStation) adminChatDrafts.set(previousStation, input.value);
    form.dataset.station = adminChatStation;
    input.value = adminChatDrafts.get(adminChatStation) || "";
    input.setCustomValidity("");
  }
  form.classList.toggle("hidden", !state.stations.includes(adminChatStation));
  const messages = state.feedback.filter((message) => message.station === adminChatStation);
  renderChatHistory(history, messages, adminChatStation, { changedConversation: changedStation });
}

function renderStationInbox() {
  if (role !== "station" || !station) return;
  const history = document.getElementById("stationInboxHistory");
  const messages = state.feedback.filter((message) => message.station === station);
  renderChatHistory(history, messages, "Fleet Administrator", { stationView: true });
  renderStationInboxComposer();
}

// Both accounts use the same timeline, with their own messages on the right.
function renderChatHistory(history, messages, recipient, { stationView = false, changedConversation = false } = {}) {
  const idPrefix = stationView ? "station-inbox-message-" : "station-message-";
  const entries = messages.flatMap((message) => [
    { id: message.id, message: message.message, date: message.createdAt || message.date, outgoing: !stationView, read: message.readAt, canReply: stationView, reportId: message.reportId },
    ...messageReplies(message).map((reply) => ({
      id: reply.id, message: reply.message, date: reply.createdAt, outgoing: stationView, read: reply.adminReadAt, quote: stationView && reply.quoted ? message.message : "",
    })),
  ]).sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));

  let previousDay = "";
  const markup = entries.map((entry) => {
    const date = new Date(entry.date || "");
    const validDate = Number.isFinite(date.getTime());
    // Older records may have only a date, with no time to display.
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(entry.date || "");
    const day = validDate ? date.toLocaleDateString("en-PH", {
      dateStyle: "medium", ...(dateOnly ? { timeZone: "UTC" } : {}),
    }) : "Date not recorded";
    const divider = day === previousDay ? "" : `<div class="station-chat-day">${esc(day)}</div>`;
    previousDay = day;
    const time = validDate && !dateOnly ? date.toLocaleTimeString("en-PH", { timeStyle: "short" }) : "";
    const sender = entry.outgoing ? "You" : recipient;
    const readBy = stationView ? "Read by administrator" : "Read by station";
    const status = entry.outgoing ? (entry.read ? readBy : "Sent") : "";
    const meta = [sender, time, status].filter(Boolean).join(" · ");
    const replyButton = entry.canReply
      ? `<button type="button" class="btn secondary station-chat-reply" onclick="replyToAdminMessage('${escId(entry.id)}')">Reply</button>`
      : "";
    const avatar = entry.canReply ? '<span class="station-inbox-bubble-avatar" aria-hidden="true">AD</span>' : "";
    const quotedText = entry.quote ? `<span class="station-chat-quoted-text">${esc(entry.quote)}</span>` : "";
    return `${divider}<article id="${idPrefix}${esc(entry.id)}" tabindex="-1" class="station-chat-message ${entry.outgoing ? "outgoing" : "incoming"}">${avatar}${quotedText}<p>${esc(entry.message)}</p><small>${esc(meta)}${entry.reportId ? " · Report feedback" : ""}</small>${reportFeedbackLink(entry.reportId)}${replyButton}</article>`;
  }).join("") || '<div class="empty station-chat-empty">No messages yet.</div>';

  if (history.innerHTML === markup && !changedConversation) return;
  const atBottom = history.scrollHeight - history.clientHeight - history.scrollTop < 32;
  const scrollTop = history.scrollTop;
  history.innerHTML = markup;
  history.scrollTop = changedConversation || atBottom ? history.scrollHeight : scrollTop;
}
// Older messages have no replies yet. Treat those as an empty conversation.
function messageReplies(message) {
  return Array.isArray(message.replies) ? message.replies : [];
}
// Collect replies the administrator has not opened, without mixing up stations.
function unreadStationReplies(stationName = null) {
  return state.feedback
    .filter((message) => stationName === null || message.station === stationName)
    .flatMap((message) => messageReplies(message)
      .filter((reply) => !reply.adminReadAt)
      .map((reply) => ({ ...reply, station: message.station, parentMessageId: message.id, parentMessage: message.message })));
}
// Show the selected message above the composer until it is sent or cleared.
function replyToAdminMessage(messageId) {
  if (role !== "station" || !isStationInboxOpen()) return;
  const message = state.feedback.find((item) => item.id === messageId && item.station === station);
  if (!message) return;
  stationInboxReplyId = message.id;
  renderStationInboxComposer();
  document.getElementById("stationInboxInput").focus();
}

function renderStationInboxComposer() {
  const field = document.getElementById("stationInboxInput");
  const send = document.getElementById("stationInboxSend");
  const messages = state.feedback.filter((item) => item.station === station);
  const quote = messages.find((item) => item.id === stationInboxReplyId);
  document.getElementById("stationInboxQuote").classList.toggle("hidden", !quote);
  document.getElementById("stationInboxQuoteText").textContent = quote?.message || "";
  field.disabled = send.disabled = messages.length === 0;
  field.placeholder = messages.length ? "Write a reply…" : "Replies open when the administrator sends a message.";
}

function sendStationInboxReply(event) {
  event.preventDefault();
  if (role !== "station" || !isStationInboxOpen() || !station) return;
  const field = document.getElementById("stationInboxInput");
  const messages = state.feedback.filter((item) => item.station === station);
  let parent = messages.find((item) => item.id === stationInboxReplyId);
  if (stationInboxReplyId && !parent) {
    stationInboxReplyId = "";
    renderStationInboxComposer();
    toast("That message is no longer available. Choose another message to reply to.");
    return;
  }
  // A reply from the composer goes with the latest administrator message unless a quote was chosen.
  parent ||= messages.slice().reverse().sort((a, b) =>
    (Date.parse(b.createdAt || b.date) || 0) - (Date.parse(a.createdAt || a.date) || 0),
  )[0];
  if (!parent) return;
  const text = field.value.trim();
  if (!text || text.length > 2000) {
    field.setCustomValidity(text ? "Keep your reply within 2,000 characters." : "Write a reply before sending.");
    field.reportValidity();
    return;
  }
  const createdAt = new Date().toISOString();
  const replyId = crypto.randomUUID();
  parent.replies = messageReplies(parent);
  parent.replies.push({ id: replyId, message: text, createdAt, adminReadAt: null, quoted: Boolean(stationInboxReplyId) });
  parent.readAt ||= createdAt;
  stationInboxReplyId = "";
  field.value = "";
  save();
  const history = document.getElementById("stationInboxHistory");
  history.scrollTop = history.scrollHeight;
  field.focus();
}

// Only opening the station conversation marks its replies read, not a background redraw.
function markStationRepliesRead(stationName) {
  if (role !== "admin" || !stationName) return;
  const readAt = new Date().toISOString();
  let changed = false;
  state.feedback.filter((message) => message.station === stationName).forEach((message) => {
    messageReplies(message).forEach((reply) => {
      if (!reply.adminReadAt) { reply.adminReadAt = readAt; changed = true; }
    });
  });
  if (changed) persist();
}
// Render only the selected station's fleet and repair history in its separate page.
function renderSelectedStationDetails() {
  const title = document.getElementById("stationDetailsTitle");
  const summary = document.getElementById("stationDetailsSummary");
  const vehicleList = document.getElementById("stationDetailsVehicles");
  const repairList = document.getElementById("stationDetailsRepairs");
  const repairVehicleFilter = document.getElementById("stationDetailsRepairVehicleFilter");
  const requestAction = document.getElementById("stationDetailsRequestAction");
  const requestDetails = document.getElementById("stationDetailsReportRequest");
  if (!title || !summary || !vehicleList || !repairList || !repairVehicleFilter || !requestAction || !requestDetails) return;
  if (role !== "admin" || !selectedStationDetail) {
    title.textContent = "Station details";
    summary.textContent = "Select a station to view details.";
    vehicleList.innerHTML = "";
    repairList.innerHTML = "";
    repairVehicleFilter.innerHTML = '<option value="">All station vehicles</option>';
    requestAction.innerHTML = "";
    requestDetails.innerHTML = "";
    requestDetails.classList.add("hidden");
    return;
  }
  const units = state.vehicles.filter((vehicle) => (vehicle.station || "Unassigned") === selectedStationDetail);
  const vehicleIds = new Set(units.map((vehicle) => vehicle.id));
  const reports = state.repairs
    .filter((report) => vehicleIds.has(report.vehicleId) || (report.submittedByRole === "station" && report.submittedByStation === selectedStationDetail))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const previousVehicleFilter = repairVehicleFilter.value;
  repairVehicleFilter.innerHTML = '<option value="">All station vehicles</option>' + units.map((vehicle) => {
    const label = `${vehicle.plate || vehicle.name || "No plate"}${vehicle.model ? ` · ${vehicle.model}` : ""}`;
    return `<option value="${esc(vehicle.id)}">${esc(label)}</option>`;
  }).join("");
  if (units.some((vehicle) => vehicle.id === previousVehicleFilter)) repairVehicleFilter.value = previousVehicleFilter;
  const selectedRepairVehicle = repairVehicleFilter.value;
  const visibleReports = reports.filter((report) => !selectedRepairVehicle || report.vehicleId === selectedRepairVehicle);
  const unreadReports = reports.filter((report) => report.submittedByRole === "station" && !report.adminReadAt).length;
  const unreadMessages = state.feedback.filter((message) => message.station === selectedStationDetail && !message.readAt).length;
  const unreadReplies = unreadStationReplies(selectedStationDetail).length;
  const distanceStats = units.map((vehicle) => odometerDistance(vehicle.id)).filter((stats) => stats.readingCount > 1);
  const stationDistance = distanceStats.length
    ? formatDistance(distanceStats.reduce((sum, stats) => sum + stats.traveled, 0))
    : "Not recorded";
  const spend = reports.reduce((sum, report) => sum + Number(report.cost || 0), 0);
  title.textContent = selectedStationDetail;
  summary.textContent = `${units.length} vehicle(s) · ${reports.length} repair report(s) · ${money(spend)} total repairs · Distance between odometer readings: ${stationDistance} · ${unreadReports} unread report(s) · ${unreadMessages} unread by station · ${unreadReplies} unread reply(s)`;
  vehicleList.innerHTML = units.length ? units.map((vehicle) => {
    const stats = odometerDistance(vehicle.id);
    const latest = stats.latest === null ? "Not recorded" : formatDistance(stats.latest);
    const traveled = stats.readingCount > 1
      ? formatDistance(stats.traveled)
      : stats.readingCount === 1 ? "Needs another reading" : "Not recorded";
    return `<article class="station-detail-vehicle">
      <div class="station-detail-vehicle-top"><span class="station-detail-vehicle-icon" aria-hidden="true">${vehicleIcon(vehicle.type)}</span><span class="tag ${vehicle.status === "Disposed" ? "neutral" : vehicle.status === "Maintenance" ? "warn" : "good"}">${esc(repairVehicleStatusLabel(vehicle.status || "Active", vehicle.repairStage))}</span></div>
      <div class="station-detail-vehicle-heading"><b>${esc(vehicle.name || vehicle.plate || "Vehicle")}</b><small>${esc(vehicle.plate || "No plate")} · ${esc(vehicle.make || "")} ${esc(vehicle.model || "")}</small></div>
      <div class="station-detail-facts"><span><small>Type</small><b>${esc(vehicle.type || "Vehicle")}</b></span><span><small>Acquired</small><b>${vehicle.acquired ? esc(new Date(vehicle.acquired + "T00:00:00").toLocaleDateString("en-PH", { month: "short", year: "numeric" })) : "—"}</b></span><span><small>Useful life</small><b>${esc(vehicle.usefulLife || "—")} ${vehicle.usefulLife ? "years" : ""}</b></span><span><small>Repairs this year</small><b>${money(yrSpend(vehicle.id))}</b></span><span><small>Latest odometer</small><b>${esc(latest)}</b></span><span><small>Distance between readings</small><b>${esc(traveled)}</b></span></div>
    <div class="station-vehicle-detail-actions"><button type="button" class="btn secondary" onclick="showDetail('${escId(vehicle.id)}')" aria-label="View details for ${esc(vehicle.name || vehicle.plate || 'vehicle')}">View details</button></div>
    </article>`;
  }).join("") : '<div class="empty">No vehicles are assigned to this station.</div>';
  repairList.innerHTML = visibleReports.length ? visibleReports.map((report) => {
    const vehicle = state.vehicles.find((item) => item.id === report.vehicleId);
    const unreadMark = report.submittedByRole === "station" && !report.adminReadAt
      ? '<span class="tag warn">Unread</span>'
      : report.submittedByRole === "station"
        ? '<span class="tag good">Read</span>'
        : "";
    return `<article class="station-detail-report"><div><b>${esc(vehicle?.plate || vehicle?.name || "Vehicle")} · ${esc(report.category || "Repair")}</b><small>${esc(report.date || "Date not recorded")} · ${esc(report.description || "No description")}</small>${unreadMark}</div><div class="station-detail-report-value"><b>${money(report.cost)}</b><small>${esc(report.odometer || "—")} km · ${esc(report.days || 0)} day(s) out</small><button type="button" class="btn secondary" onclick="showStationReportDetails('${escId(report.id)}')">View details</button></div></article>`;
  }).join("") : selectedRepairVehicle
    ? '<div class="empty">No repair reports are recorded for this vehicle.</div>'
    : '<div class="empty">No repair reports have been submitted for this station.</div>';
  const stationIndex = state.stations.indexOf(selectedStationDetail);
  const hasActiveVehicle = units.some((vehicle) => vehicle.status !== "Disposed");
  const pendingRequests = state.reportRequests
    .filter((request) => request.station === selectedStationDetail && request.status === "pending")
    .sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
  // Each note has its own cancel button, so cancelling one keeps the others open.
  requestDetails.innerHTML = pendingRequests.length
    ? `<h3>Pending report requests (${pendingRequests.length})</h3><div class="admin-report-request-list">${pendingRequests.map((request) => {
      const requestedAt = new Date(request.requestedAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
      return `<article class="admin-report-request"><div><b>Requested ${esc(requestedAt)}</b><p class="report-request-instructions">${esc(reportRequestInstructions(request))}</p></div><button type="button" class="btn danger" onclick="cancelStationReportRequest('${escId(request.id)}')">Cancel request</button></article>`;
    }).join("")}</div>`
    : '<h3>Report requests</h3><div class="empty">No pending report requests for this station. Use Request report to send instructions.</div>';
  renderStationFeatureMenu();
  const requestButton = `<button class="btn secondary" onclick="requestStationReport(${stationIndex})" ${hasActiveVehicle ? "" : "disabled title=\"Assign an active vehicle before requesting a report\""}>${pendingRequests.length ? "Request another report" : "Request report"}</button>`;
  requestAction.innerHTML = stationIndex < 0 ? "" : `${requestButton}<button type="button" class="btn primary" onclick="messageSelectedStation()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9H13a8.5 8.5 0 0 1 8 8v.5Z"/></svg>Message station</button>`;
}
// Show new reports, station replies, and admin messages still unread by stations.
function renderAdminNotifications() {
  const list = document.getElementById("adminNotificationsList");
  if (!list) return;
  if (role !== "admin") { list.innerHTML = ""; return; }
  const reports = state.repairs
    .filter((report) => report.submittedByRole === "station" && !report.adminReadAt)
    .map((report) => {
      const vehicle = state.vehicles.find((item) => item.id === report.vehicleId);
      return {
        type: "report",
        id: report.id,
        station: report.submittedByStation || vehicle?.station || "Unknown station",
        createdAt: report.createdAt || report.date,
        title: "New maintenance report",
        detail: `${vehicle?.plate || vehicle?.name || "Vehicle"} · ${report.category || "Maintenance"} · ${money(report.cost)}`,
        message: report.description || "A station submitted a maintenance report.",
      };
    });
  const messages = state.feedback
    .filter((message) => !message.readAt && !message.adminSeenAt)
    .map((message) => ({
      type: "message",
      id: message.id,
      station: message.station,
      createdAt: message.createdAt || message.date,
      title: "Message not yet read by station",
      detail: "Administrator feedback",
      message: message.message,
    }));
  const replies = unreadStationReplies().map((reply) => ({
    type: "reply",
    id: reply.id,
    station: reply.station,
    createdAt: reply.createdAt,
    title: "New reply from station",
    detail: `Reply to: ${String(reply.parentMessage || "Administrator message").slice(0, 120)}`,
    message: reply.message,
  }));
  const notifications = [...reports, ...messages, ...replies]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  list.innerHTML = notifications.length ? notifications.map((item) => {
    const time = item.createdAt
      ? new Date(item.createdAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
      : "Date not recorded";
    const statusLabel = item.type === "report" ? "Unread report" : item.type === "reply" ? "Unread reply" : "Unread by station";
    return `<article class="admin-notification-item"><div class="admin-notification-head"><div><b>${esc(item.title)}</b><small>${esc(item.station)} · ${esc(time)}</small></div><span class="tag warn">${statusLabel}</span></div><div class="admin-notification-detail"><b>${esc(item.detail)}</b><p>${esc(item.message)}</p></div><button type="button" class="btn secondary" onclick="openAdminNotification('${item.type}','${escId(item.id)}')">Open ${esc(item.station)}</button></article>`;
  }).join("") : '<div class="empty">No new station reports or unread messages.</div>';
}
// Open reports on the station page and messages in the floating chat.
function openAdminNotification(type, itemId) {
  if (role !== "admin") return;
  let stationName = "";
  let chatMessageId = "";
  if (type === "report") {
    const report = state.repairs.find((item) => item.id === itemId && item.submittedByRole === "station");
    const vehicle = report && state.vehicles.find((item) => item.id === report.vehicleId);
    if (!report || !vehicle) return toast("This station report is no longer available.");
    stationName = report.submittedByStation || vehicle.station || "Unassigned";
    report.adminReadAt = new Date().toISOString();
  } else if (type === "reply") {
    const parent = state.feedback.find((message) => messageReplies(message).some((reply) => reply.id === itemId));
    if (!parent) return toast("This reply is no longer available.");
    stationName = parent.station;
    chatMessageId = itemId;
  } else if (type === "message") {
    const message = state.feedback.find((item) => item.id === itemId);
    if (!message) return toast("This station message is no longer available.");
    stationName = message.station;
    chatMessageId = itemId;
    message.adminSeenAt = new Date().toISOString();
  } else {
    return;
  }
  if (type === "report") {
    selectedStationDetail = stationName;
    selectedStationFeature = "reports";
    save();
    nav("stationDetail");
    return;
  }
  if (type === "message") persist();
  setAdminChatOpen(true, stationName);
  if (chatMessageId) {
    const conversation = document.getElementById(`station-message-${chatMessageId}`);
    conversation?.scrollIntoView({ behavior: "smooth", block: "center" });
    conversation?.focus({ preventScroll: true });
  }
}
// Older requests have no written instructions, so give them the original reminder.
function reportRequestInstructions(request) {
  const instructions = typeof request.instructions === "string" ? request.instructions.trim() : "";
  return instructions || "Please submit a current maintenance report for one of your station vehicles.";
}
// Write the request first, like adding a note before sending an envelope.
function requestStationReport(index) {
  if (role !== "admin") return;
  const name = state.stations[index];
  if (!name) return;
  if (!state.vehicles.some((vehicle) => vehicle.station === name && vehicle.status !== "Disposed")) {
    return toast("Assign an active vehicle to this station before requesting a report.");
  }
  modal(
    "Request maintenance report",
    "",
    `<form id="reportRequestForm" class="form"><div class="form-grid"><div class="field full"><label for="reportRequestRecipient">Station</label><input id="reportRequestRecipient" value="${esc(name)}" readonly></div><div class="field full"><label for="reportRequestInstructions">Request instructions *</label><textarea id="reportRequestInstructions" rows="5" required maxlength="2000" aria-describedby="reportRequestHelp" placeholder="Example: Submit the latest oil-change report for Patrol Pickup 01. Include the service date, odometer reading, cost, and receipt photo."></textarea><small id="reportRequestHelp" class="muted-note">The station will see these instructions in Notifications and Create report. Up to 2,000 characters.</small></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button type="submit" class="btn primary">Send request</button></div></form>`,
  );
  const instructionsInput = document.getElementById("reportRequestInstructions");
  // One click sends this draft once; a new draft can create another request.
  let sent = false;
  instructionsInput.addEventListener("input", () => instructionsInput.setCustomValidity(""));
  document.getElementById("reportRequestForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (role !== "admin" || sent) return;
    const instructions = instructionsInput.value.trim();
    if (!instructions || instructions.length > 2000) {
      instructionsInput.setCustomValidity(!instructions ? "Write what the station should submit." : "Keep the instructions within 2,000 characters.");
      instructionsInput.reportValidity();
      return;
    }
    // Check again in case the station or its vehicles changed while the note was open.
    if (!state.stations.includes(name)) return toast("This station is no longer available.");
    if (!state.vehicles.some((vehicle) => vehicle.station === name && vehicle.status !== "Disposed")) {
      return toast("Assign an active vehicle to this station before requesting a report.");
    }
    sent = true;
    state.reportRequests.push({
      id: crypto.randomUUID(),
      station: name,
      instructions,
      requestedAt: new Date().toISOString(),
      status: "pending",
    });
    if (currentNav === "stationDetail" && selectedStationDetail === name) selectedStationFeature = "requests";
    save();
    closeModal();
    toast(`Report requested from ${name}.`);
  });
  instructionsInput.focus();
}
// Stop a pending request, but keep its record so we know what happened to it.
function cancelStationReportRequest(requestId) {
  if (role !== "admin") return;
  const request = state.reportRequests.find((item) => item.id === requestId && item.status === "pending");
  if (!request) return toast("This report request is no longer pending.");
  request.status = "cancelled";
  request.cancelledAt = new Date().toISOString();
  // Pending-only notices and counters disappear when the screen redraws.
  save();
  toast(`Report request cancelled for ${request.station}.`);
}
// A message is marked read when its station opens the conversation.
function markStationMessagesRead() {
  const unread = state.feedback.filter((item) => item.station === station && !item.readAt);
  if (!unread.length) return;
  const readAt = new Date().toISOString();
  unread.forEach((item) => { item.readAt = readAt; });
  persist();
}

// Open the conversation in place so the station can keep working on its current page.
function setStationInboxOpen(open) {
  if (role !== "station" || !station) return;
  const panel = document.getElementById("stationInboxPanel");
  const launcher = document.getElementById("stationInboxToggle");
  panel.classList.toggle("hidden", !open);
  launcher.setAttribute("aria-expanded", String(open));
  if (!open) {
    launcher.focus({ preventScroll: true });
    return;
  }
  markStationMessagesRead();
  render();
  const history = document.getElementById("stationInboxHistory");
  history.scrollTop = history.scrollHeight;
  document.getElementById("stationInboxClose").focus({ preventScroll: true });
}

function isStationInboxOpen() {
  return !document.getElementById("stationInboxPanel").classList.contains("hidden");
}

function openStationMessage(messageId) {
  if (role !== "station" || !state.feedback.some((item) => item.id === messageId && item.station === station)) return;
  setStationInboxOpen(true);
  focusStationInboxMessage(messageId);
}

function focusStationInboxMessage(messageId) {
  const message = document.getElementById(`station-inbox-message-${messageId}`);
  message?.scrollIntoView({ block: "nearest" });
  message?.focus({ preventScroll: true });
}

// Mark open report requests read when the notification page opens.
function markStationNotificationsRead() {
  if (role !== "station") return;
  const readAt = new Date().toISOString();
  let changed = false;
  state.reportRequests.forEach((item) => {
    if (item.station === station && item.status === "pending" && !item.readAt) { item.readAt = readAt; changed = true; }
  });
  if (changed) persist();
}
// Show unread admin messages to stations and new station activity to administrators.
function updateNotificationBell(adminAlertCount) {
  const button = document.getElementById("alertsBtn");
  const ping = document.getElementById("notificationPing");
  if (!button || !ping) return;
  const unreadMessages = role === "station"
    ? state.feedback.filter((item) => item.station === station && !item.readAt).length
    : 0;
  const messageBadge = document.getElementById("stationInboxBadge");
  messageBadge.textContent = unreadMessages || "";
  messageBadge.classList.toggle("hidden", unreadMessages === 0);
  document.getElementById("stationInboxToggle").classList.toggle("has-unread", unreadMessages > 0);
  const launcherLabel = unreadMessages ? `Messages (${unreadMessages} unread)` : "Messages";
  document.getElementById("stationInboxToggle").setAttribute("aria-label", launcherLabel);
  const unreadStationCount = role === "station"
    ? unreadMessages +
      state.reportRequests.filter((item) => item.station === station && item.status === "pending" && !item.readAt).length
    : 0;
  const unreadAdminReports = state.repairs.filter((report) => report.submittedByRole === "station" && !report.adminReadAt).length;
  const unreadAdminMessages = state.feedback.filter((message) => !message.readAt && !message.adminSeenAt).length;
  const unreadReplies = role === "admin" ? unreadStationReplies().length : 0;
  const adminBadge = document.getElementById("adminChatBadge");
  adminBadge.textContent = unreadReplies || "";
  adminBadge.classList.toggle("hidden", unreadReplies === 0);
  document.getElementById("adminChatToggle").classList.toggle("has-unread", unreadReplies > 0);
  document.getElementById("adminChatToggle").setAttribute("aria-label", unreadReplies ? `Station messages (${unreadReplies} unread)` : "Station messages");
  const count = role === "station"
    ? unreadStationCount
    : role === "admin"
      ? unreadAdminReports + unreadAdminMessages + unreadReplies
      : adminAlertCount;
  ping.classList.toggle("hidden", count === 0);
  ping.textContent = count > 99 ? "99+" : String(count);
  button.classList.toggle("has-unread", count > 0);
  button.title = role === "station" ? `Admin notifications${count ? ` (${count} new)` : ""}` : `Notifications${count ? ` (${count} new)` : ""}`;
  button.setAttribute("aria-label", button.title);
}
// Jump from a report-request notification to the station's report form and request details.
function openRequestedReport(requestId) {
  if (role !== "station") return;
  const request = state.reportRequests.find((item) => item.id === requestId && item.station === station && item.status === "pending");
  if (!request) return toast("This report request is no longer pending.");
  nav("report");
  const card = document.getElementById(`station-request-${requestId}`);
  card?.scrollIntoView({ behavior: "smooth", block: "center" });
  card?.focus({ preventScroll: true });
}
// Open a maintenance form from the station's pending request notice.
function startReportForRequest(requestId) {
  if (role !== "station") return;
  const request = state.reportRequests.find((item) => item.id === requestId && item.station === station && item.status === "pending");
  const vehicleId = document.getElementById("reportCarSelect")?.value;
  if (!request) return toast("This report request is no longer pending.");
  if (!vehicleId) return toast("Your station has no vehicle available for a report.");
  addRepair(vehicleId, requestId);
}
// Render admin station controls and show the default demo login for each station.
function renderStationManager() {
  const list = document.getElementById("stationManagerList");
  if (!list) return;
  if (role !== "admin") { list.innerHTML = ""; return; }
  list.innerHTML = state.stations.map((name, index) => `<div class="station-manager-row"><button type="button" class="station-manager-name" onclick="openStationReportDetails(${index})"><b>${esc(name)}</b><small>Click to view vehicles and reports · Login: <code>${esc(stationLoginName(name))}</code></small></button><button class="btn danger" onclick="deleteStation(${index})">Delete</button></div>`).join("") || '<div class="muted-note">No stations added yet.</div>';
}
function deleteStation(index) {
  if (role !== "admin") return;
  const name = state.stations[index];
  if (!name) return;
  if (!window.confirm(`Delete ${name}? Its vehicles will be retained as Unassigned, and its feedback and report requests will be removed.`)) return;
  if (FleetwiseServer.online) {
    FleetwiseServer.deleteStation(name).then(() => toast("Station deleted. Its vehicles remain in the fleet as Unassigned."), (error) => toast(error.message));
    return;
  }
  state.vehicles.forEach((v) => { if (v.station === name) v.station = "Unassigned"; });
  state.feedback = state.feedback.filter((f) => f.station !== name);
  state.reportRequests = state.reportRequests.filter((request) => request.station !== name);
  state.stations = state.stations.filter((s) => s !== name);
  save(); toast("Station deleted. Its vehicles remain in the fleet as Unassigned.");
}
// Build a reviewable report draft from saved monthly repair and fleet records.
function generateReport(kind) {
  if (role !== "admin") return;
  const month = document.getElementById("reportMonth").value || localDateValue().slice(0, 7);
  const target = document.getElementById("reportTargetStation").value;
  const stations = reportStationNames();
  const selected = stations.includes(target) ? target : "";
  const selectedStations = selected ? [selected] : stations;
  const scope = selected || "All stations";
  const reportType = kind === "station" ? "Station summary" : "Monthly fleet report";
  const title = `${reportType} · ${scope} · ${month}`;
  const lines = [title, "Generated from fleet records. Review and validate before official use.", ""];
  const summary = [];
  const notes = [];
  for (const name of selectedStations) {
    const units = state.vehicles.filter((v) => (v.station || "Unassigned") === name);
    const ids = new Set(units.map((v) => v.id));
    const repairs = state.repairs.filter((r) => ids.has(r.vehicleId) && String(r.date || "").startsWith(month));
    const spend = repairs.reduce((n, r) => n + Number(r.cost || 0), 0);
    const downtime = repairs.reduce((n, r) => n + Number(r.days || 0), 0);
    const high = units.filter(inWatch).length;
    summary.push([name, units.length, repairs.length, money(spend), downtime, high]);
    lines.push(`${name}: ${units.length} assigned unit(s); ${repairs.length} repair report(s); ${money(spend)} repair spend; ${downtime} downtime day(s); ${high} unit(s) flagged for replacement review.`);
    const top = repairs.slice().sort((a,b) => Number(b.cost || 0) - Number(a.cost || 0))[0];
    const observations = [];
    if (top) observations.push(`Observation: highest single repair cost was ${money(top.cost)} for ${top.description || "a reported repair"}.`);
    if (high) observations.push(`Suggested follow-up: review the ${high} flagged unit(s) for maintenance history, condition, and replacement planning.`);
    if (!repairs.length) observations.push("Observation: no repair reports were recorded for this period.");
    lines.push(...observations);
    notes.push(...observations.map((line) => `${name} — ${line}`));
    lines.push("");
  }
  if (!summary.length) {
    const empty = "No stations or assets were registered when this report was generated.";
    lines.push(empty);
    notes.push(empty);
  }
  state.generatedReports.push({ id: crypto.randomUUID(), title, summary, notes, body: lines.join("\n"), createdAt: new Date().toLocaleString() });
  save(); toast("Report draft generated.");
}
function reportFormatPicker() {
  return `<label>File format <select>
    <option value="txt">TXT (.txt)</option>
    <option value="docx">Word (.docx)</option>
    <option value="pdf">PDF (.pdf)</option>
  </select></label>`;
}

const reportExportScripts = {
  word: { url: "https://cdn.jsdelivr.net/npm/docx@9.15.4/dist/index.iife.js", integrity: "sha384-pnih32MAXAvpsknjlsdWUacwgQHvAxkewa/9qzMt3QzGsQ650lOO6G4saSvrt5De" },
  pdf: { url: "https://cdn.jsdelivr.net/npm/pdfmake@0.3.15/build/pdfmake.min.js", integrity: "sha384-lJjkNYQHjhYWjPQ1J+VRmUWLHQmI3rSWm4a1O5DgTZE9pnOWGEIZrB1+6CPiCBO4" },
  fonts: { url: "https://cdn.jsdelivr.net/npm/pdfmake@0.3.15/build/vfs_fonts.js", integrity: "sha384-9S7Ilxk6Bury0z1E97Cu5/6L5cbtrw+G107/510IFVp+yr3HL03mhYwvDqMVryit" },
};
const reportScriptLoads = new Map();

// Load each export library on demand and allow another attempt after a network error.
function loadReportScript(key) {
  if (!reportScriptLoads.has(key)) {
    const { url, integrity } = reportExportScripts[key];
    const loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error("Could not load the report export library."));
      };
      document.head.append(script);
    }).catch((error) => {
      reportScriptLoads.delete(key);
      throw error;
    });
    reportScriptLoads.set(key, loading);
  }
  return reportScriptLoads.get(key);
}

function reportExportContent(report) {
  const summary = Array.isArray(report.summary) ? report.summary : [];
  const headers = report.headers || ["Station", "Units", "Reports", "Repair spend", "Downtime (days)", "Flagged units"];
  // Older reports saved only text, so use that text in their Word and PDF exports.
  const notes = Array.isArray(report.notes) ? report.notes : String(report.body || "").split("\n");
  return {
    table: summary.length ? [headers, ...summary] : [],
    notes: notes.filter((line) => line.trim()),
    subtitle: report.subtitle || `Generated ${report.createdAt} · Review before official use.`,
  };
}

async function makeWordReport(report) {
  await loadReportScript("word");
  const { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } = window.docx;
  const { table, notes, subtitle } = reportExportContent(report);
  const children = [
    new Paragraph({ children: [new TextRun({ text: "FLEETWISE", bold: true, color: "2367AD" })] }),
    new Paragraph({ text: report.title, heading: "Heading1" }),
    new Paragraph({ text: subtitle, spacing: { after: 240 } }),
  ];
  if (table.length) {
    children.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: table.map((row, index) => new TableRow({
        tableHeader: index === 0,
        children: row.map((value) => new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: String(value), bold: index === 0 })] })],
        })),
      })),
    }));
  }
  children.push(...notes.map((text) => new Paragraph({ text, spacing: { before: 140 } })));
  return Packer.toBlob(new Document({ title: report.title, sections: [{ children }] }));
}

async function makePdfReport(report) {
  await loadReportScript("pdf");
  await loadReportScript("fonts");
  const { table, notes, subtitle } = reportExportContent(report);
  const content = [
    { text: "FLEETWISE", bold: true, color: "#2367ad" },
    { text: report.title, fontSize: 19, bold: true, margin: [0, 5, 0, 5] },
    { text: subtitle, color: "#465d76", margin: [0, 0, 0, 16] },
  ];
  if (table.length) {
    content.push({
      layout: "lightHorizontalLines",
      margin: [0, 0, 0, 12],
      table: {
        headerRows: 1,
        widths: table[0].length === 2 ? [145, "*"] : ["*", "auto", "auto", "auto", "auto", "auto"],
        body: table.map((row, index) => row.map((value) => ({ text: String(value), bold: index === 0 }))),
      },
    });
  }
  content.push(...notes.map((text) => ({ text, margin: [0, 0, 0, 8] })));
  return window.pdfMake.createPdf({
    info: { title: report.title },
    pageSize: "A4",
    pageMargins: [36, 40, 36, 40],
    defaultStyle: { fontSize: 10, color: "#142c4a" },
    content,
  }).getBlob();
}

function downloadReport(index, button) {
  const report = state.generatedReports[index];
  if (role !== "admin" || !report) return;
  const name = report.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "fleetwise-report";
  return exportReport(report, name, button);
}

async function exportReport(report, name, button) {
  if (button.disabled) return;
  const format = button.closest(".report-export").querySelector("select").value;
  if (!["txt", "docx", "pdf"].includes(format)) return;
  const buttonLabel = button.textContent;

  button.disabled = true;
  button.textContent = "Preparing…";
  try {
    let blob;
    if (format === "docx") blob = await makeWordReport(report);
    else if (format === "pdf") blob = await makePdfReport(report);
    else blob = new Blob([report.body], { type: "text/plain;charset=utf-8" });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.${format}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    console.error("Fleetwise report download failed:", error);
    toast("Could not download this report. Check your connection and try again, or choose TXT.");
  } finally {
    button.disabled = false;
    button.textContent = buttonLabel;
  }
}
// Remove only the selected saved report after a confirmation click.
function deleteGeneratedReport(index) {
  if (role !== "admin" || !state.generatedReports[index]) return;
  const title = state.generatedReports[index].title;
  if (!window.confirm(`Delete "${title}"? This cannot be undone.`)) return;
  state.generatedReports.splice(index, 1);
  save();
  toast("Generated report deleted.");
}
function toast(msg) {
  let r = document.getElementById("toastRoot");
  r.innerHTML = '<div class="toast">' + esc(msg) + "</div>";
  setTimeout(() => (r.innerHTML = ""), 2800);
}
// Remember which button opened the dialog so keyboard focus can return to it.
let modalOpener = null;
function modal(title, sub, body) {
  const root = document.getElementById("modalRoot");
  if (!root.innerHTML) modalOpener = document.activeElement;
  root.innerHTML =
    `<div class="modal-bg" onclick="if(event.target===this)closeModal()"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1"><div class="modal-head"><div><h2 id="modalTitle">${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div><button type="button" class="close" aria-label="Close" onclick="closeModal()">×</button></div>${body}</section></div>`;
  // Connect each plain label to its field so tapping the label selects the field.
  root.querySelectorAll(".field").forEach((field, index) => {
    const label = field.querySelector(":scope > label:not([for])");
    const control = field.querySelector(":scope > :is(input, select, textarea):not([hidden])");
    if (!label || !control) return;
    control.id ||= `modalField${index}`;
    label.htmlFor = control.id;
  });
  document.getElementById("appShell").inert = true;
  document.body.style.overflow = "hidden";
  root.querySelector(".modal").focus();
}
function closeModal() {
  document.getElementById("modalRoot").innerHTML = "";
  document.getElementById("appShell").inert = false;
  document.body.style.overflow = "";
  if (modalOpener?.isConnected) modalOpener.focus({ preventScroll: true });
  modalOpener = null;
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.getElementById("modalRoot").innerHTML) closeModal();
});
// "ABC 1234" and "abc-1234" are the same plate.
function plateTaken(plate, exceptId = "") {
  const clean = (value) => String(value || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
  return Boolean(clean(plate)) && state.vehicles.some((item) => item.id !== exceptId && clean(item.plate) === clean(plate));
}
// An odometer should not go down over time. Returns a question to ask when it seems to.
function odometerWarning(vehicleId, date, reading) {
  if (String(reading ?? "").trim() === "") return "";
  const km = Number(reading);
  const readings = [
    ...state.repairs.filter((item) => item.vehicleId === vehicleId).map((item) => [item.date, item.odometer]),
    ...state.maintenanceScheduleHistory.filter((item) => item.vehicleId === vehicleId).map((item) => [item.completedDate, item.completedOdometer]),
  ].filter(([day, value]) => day && String(value ?? "").trim() !== "").map(([day, value]) => [String(day), Number(value)]);
  const higher = Math.max(...readings.filter(([day]) => day <= date).map(([, value]) => value));
  if (higher > km) return `The odometer (${formatDistance(km)}) is lower than an earlier reading (${formatDistance(higher)}). Save it anyway?`;
  const lower = Math.min(...readings.filter(([day]) => day > date).map(([, value]) => value));
  if (lower < km) return `The odometer (${formatDistance(km)}) is higher than a later reading (${formatDistance(lower)}). Save it anyway?`;
  return "";
}
function addVehicle() {
  if (role !== "admin")
    return toast("Administrator access is required to add assets.");
  modal(
    "Add fleet asset",
    "",
    `<form id="assetForm" class="form"><div class="form-grid"><h3 class="form-section">Vehicle details</h3><div class="field"><label>Asset type *</label><select name="type" required><option>Vehicle</option><option>Motorcycle</option></select></div><div class="field"><label>Asset name *</label><input name="name" required placeholder="e.g. Patrol Unit 01"></div><div class="field"><label>Plate / asset no.</label><input name="plate" placeholder="ABC 1234"></div><div class="field"><label>Make *</label><input name="make" required placeholder="Toyota"></div><div class="field"><label>Model *</label><input name="model" required placeholder="Hilux"></div><div class="field"><label>Station / office *</label><select name="station" required>${stationOptions("", true)}</select></div><h3 class="form-section">Acquisition &amp; lifecycle</h3><div class="field"><label>Acquisition type *</label><select name="acquisition" required><option>Organic</option><option>Donation</option><option>Loaned</option></select></div><div class="field"><label>Date acquired *</label><input name="acquired" type="date" required max="${localDateValue()}" value="${localDateValue()}"></div><div class="field"><label>Useful life (years) *</label><input name="usefulLife" type="number" min="1" required placeholder="10"></div><div class="field"><label>Replacement cost estimate (₱)</label><input name="replacementCost" type="number" min="0" step="0.01" placeholder="2500000"></div><div class="field full"><label>Acquisition notes / funding source</label><textarea name="notes" placeholder="Funding source, donor, or loan reference…"></textarea></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Save asset</button></div></form>`,
  );
  document.getElementById("assetForm").onsubmit = (e) => {
    e.preventDefault();
    let d = Object.fromEntries(new FormData(e.target));
    if (plateTaken(d.plate)) return toast("Another vehicle already has that plate number.");
    d.id = crypto.randomUUID();
    d.status = "Active";
    d.createdAt = new Date().toISOString();
    state.vehicles.push(d);
    save();
    closeModal();
    toast("Asset added to the fleet register.");
  };
}
// Show the custom category box when the report category is Other.
function updateRepairCategoryField(focus = false) {
  const select = document.getElementById("repairCategory");
  const field = document.getElementById("repairOtherCategoryField");
  const input = document.getElementById("repairOtherCategory");
  if (!select || !field || !input) return;
  const isOther = select.value === "Other";
  field.classList.toggle("hidden", !isOther);
  input.required = isOther;
  input.disabled = !isOther;
  input.setCustomValidity("");
  if (isOther && focus) input.focus();
}
// Keep the instructions in sync with the request the station chooses to answer.
function updateRepairRequestInstructions() {
  const select = document.getElementById("repairReportRequest");
  const note = document.getElementById("repairRequestInstructions");
  if (!select || !note) return;
  const request = role === "station" && state.reportRequests.find((item) => item.id === select.value && item.station === station && item.status === "pending");
  note.textContent = request ? reportRequestInstructions(request) : "This report is not linked to an administrator request.";
}
const repairStageLabels = {
  ongoing: "Ongoing repair",
  pending: "Pending repair",
};

function repairStageLabel(stage) {
  return Object.hasOwn(repairStageLabels, stage) ? repairStageLabels[stage] : "";
}

function repairVehicleStatusLabel(status, stage) {
  if (status === "Active") return "Serviceable";
  if (status !== "Maintenance") return status || "Not recorded";
  const detail = repairStageLabel(stage);
  return detail ? `Unserviceable · ${detail}` : "Unserviceable";
}

function repairStageField(currentStage) {
  const options = Object.entries(repairStageLabels).map(([value, label]) =>
    `<option value="${value}" ${currentStage === value ? "selected" : ""}>${label}</option>`,
  ).join("");
  return `<div id="vehicleRepairStageField" class="field hidden"><label for="vehicleRepairStage">Repair stage *</label><select id="vehicleRepairStage" name="repairStage" disabled><option value="">Choose a repair stage</option>${options}</select></div>`;
}

function wireRepairStageField(statusId) {
  const status = document.getElementById(statusId);
  const field = document.getElementById("vehicleRepairStageField");
  const select = document.getElementById("vehicleRepairStage");
  const update = () => {
    const unserviceable = status.value === "Maintenance";
    field.classList.toggle("hidden", !unserviceable);
    select.disabled = !unserviceable;
    select.required = unserviceable;
  };
  status.addEventListener("change", update);
  update();
}

function addRepair(id, requestId = "") {
  window.repairPhotoData = null;
  damageCheck = null;
  let v = state.vehicles.find((x) => x.id === id);
  if (!v) return;
  if (role === "station" && String(v.station || "").toLowerCase() !== String(station || "").toLowerCase()) return toast("You can only log repairs for your station's vehicles.");
  const pendingRequests = role === "station"
    ? state.reportRequests.filter((request) => request.station === station && request.status === "pending")
      .sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)))
    : [];
  if (requestId && !pendingRequests.some((request) => request.id === requestId)) return toast("This report request is no longer pending.");
  // A request's Start report button selects that exact note. General reports can choose one.
  const selectedRequestId = requestId || (pendingRequests.length === 1 ? pendingRequests[0].id : "");
  const requestNote = pendingRequests.length
    ? `<div class="form-note report-request-note"><div class="field"><label for="repairReportRequest">Responding to request</label><select id="repairReportRequest" name="reportRequestId" aria-describedby="repairRequestInstructions"><option value="">General report (no request)</option>${pendingRequests.map((request) => `<option value="${esc(request.id)}" ${request.id === selectedRequestId ? "selected" : ""}>${esc(new Date(request.requestedAt).toLocaleString("en-PH", { dateStyle: "short", timeStyle: "short" }))} · ${esc(reportRequestInstructions(request).replace(/\s+/g, " ").slice(0, 100))}</option>`).join("")}</select></div><p id="repairRequestInstructions" class="report-request-instructions"></p></div>`
    : "";
  const currentStatus = repairVehicleStatusLabel(v.status || "Active", v.repairStage);
  const statusOptions = v.status === "Disposed"
    ? '<option value="">Keep current status (Disposed)</option>'
    : `<option value="">Keep current status (${esc(currentStatus)})</option><option value="Active">Serviceable</option><option value="Maintenance">Unserviceable</option>`;
  modal(
    "Create maintenance report",
    "Add a service event to " +
      esc(v.name || v.plate || v.make + " " + v.model) +
      ".",
    `<form id="repairForm" class="form">${requestNote}<div class="form-note">Take a clear photo of the receipt or work order. OCR reads it in this browser and fills likely fields; review and correct everything before saving.</div><div class="form-grid"><h3 class="form-section">Receipt or work order</h3><div class="field full"><label>Receipt / work order photo</label><div class="photo-actions"><button type="button" id="takeRepairPhoto" class="btn primary">Take a photo</button><button type="button" id="chooseRepairPhoto" class="btn secondary">Choose an image</button></div><input id="repairPhoto" type="file" accept="image/*" capture="environment" hidden><input id="repairPhotoFile" type="file" accept="image/*" hidden><small id="photoStatus" class="muted-note">Take a photo or choose an image to auto-fill the form.</small></div><h3 class="form-section">AI damage check</h3><div class="field full damage-check"><label>Vehicle damage photo</label><div class="photo-actions"><button type="button" id="takeDamagePhoto" class="btn primary">Take a photo</button><button type="button" id="chooseDamagePhoto" class="btn secondary">Choose an image</button></div><input id="damageCamera" type="file" accept="image/*" capture="environment" hidden><input id="damageFile" type="file" accept="image/*" hidden><small id="damageStatus" class="muted-note" role="status">Take a close-up of the damaged part.${v.type === "Motorcycle" ? " Results may be less accurate on motorcycles." : ""}</small><canvas id="damageCanvas" class="damage-canvas hidden" role="img" aria-label="Vehicle photo with possible damage marked"></canvas><div id="damageResults" class="damage-results hidden"></div></div><h3 class="form-section">Service details</h3><div class="field"><label>Car</label><input value="${esc(v.plate || v.make + " " + v.model)}" readonly></div><div class="field"><label>Date *</label><input name="date" type="date" required max="${localDateValue()}" value="${localDateValue()}"></div><div class="field"><label>Odometer (km)</label><input name="odometer" type="number" min="0" placeholder="000000"></div><div class="field"><label for="repairCategory">Category *</label><select id="repairCategory" name="category" required><option>Brakes</option><option>Engine</option><option>Tires</option><option>Electrical</option><option>Preventive maintenance</option><option>Body / exterior</option><option>Other</option></select></div><div id="repairOtherCategoryField" class="field full hidden"><label for="repairOtherCategory">Specify repair category *</label><input id="repairOtherCategory" name="otherCategory" type="text" maxlength="100" disabled placeholder="e.g. Air conditioning or transmission"></div><div class="field"><label>Cost (₱) *</label><input name="cost" type="number" min="0" step="0.01" required placeholder="0.00"></div><div class="field"><label>Days out of service</label><input name="days" type="number" min="0" placeholder="0"></div><h3 class="form-section">Vehicle status &amp; notes</h3><div class="field"><label for="repairVehicleStatus">Vehicle status after submission</label><select id="repairVehicleStatus" name="vehicleStatus">${statusOptions}</select></div>${repairStageField(v.repairStage)}<div class="field full"><label>Description *</label><textarea name="description" required placeholder="What was repaired?"></textarea></div><div class="field full"><label>Service provider / reference</label><input name="provider" placeholder="Workshop, work order, invoice reference"></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Save maintenance report</button></div></form>`,
  );
  wireRepairStageField("repairVehicleStatus");
  wireDamageCheck();
  const cameraInput = document.getElementById("repairPhoto");
  const imageInput = document.getElementById("repairPhotoFile");
  if (pendingRequests.length) {
    document.getElementById("repairReportRequest").value = selectedRequestId;
    document.getElementById("repairReportRequest").addEventListener("change", updateRepairRequestInstructions);
    updateRepairRequestInstructions();
  }
  document.getElementById("repairCategory").addEventListener("change", () => updateRepairCategoryField(true));
  document.getElementById("repairOtherCategory").addEventListener("input", (event) => event.target.setCustomValidity(""));
  updateRepairCategoryField();
  document.getElementById("takeRepairPhoto").onclick = () => cameraInput.click();
  document.getElementById("chooseRepairPhoto").onclick = () => imageInput.click();
  [cameraInput, imageInput].forEach((input) => input.addEventListener("change", async (event) => {
    const file = event.target.files[0]; if (!file) return;
    const status = document.getElementById("photoStatus");
    const image = await compressReceiptImage(file);
    const readFile = () => new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(image); });
    window.repairPhotoData = await readFile();
    if (!window.Tesseract) { status.textContent = "Photo attached. OCR couldn't load; check your internet connection, then try again."; return; }
    status.textContent = "Reading the photo… the first scan can take a little while.";
    try {
      if (!window.repairOcrWorker) window.repairOcrWorker = await Tesseract.createWorker("eng", 1, { logger: (m) => { if (m.status === "recognizing text" && document.getElementById("photoStatus")) status.textContent = `Reading photo… ${Math.round((m.progress || 0) * 100)}%`; } });
      const { data } = await window.repairOcrWorker.recognize(image);
      const text = (data.text || "").replace(/\r/g, "\n").trim();
      if (!text) { status.textContent = "No readable text found. Try a clearer photo or fill the fields manually."; return; }
      autofillRepairFromText(text);
      status.textContent = "Photo read. Check the highlighted values and correct anything OCR got wrong.";
    } catch (error) {
      console.error("Receipt OCR failed", error);
      status.textContent = "Could not read the photo. Check internet access and try again, or fill the form manually.";
    }
  }));
  let reportSubmitted = false;
  document.getElementById("repairForm").onsubmit = (e) => {
    e.preventDefault();
    if (reportSubmitted) return;
    let d = Object.fromEntries(new FormData(e.target));
    if (d.category === "Other") {
      const category = String(d.otherCategory || "").trim();
      if (!category || category.length > 100) {
        const input = document.getElementById("repairOtherCategory");
        input.setCustomValidity(category ? "Keep the repair category within 100 characters." : "Enter the repair category.");
        input.reportValidity();
        return;
      }
      d.category = category;
    }
    delete d.otherCategory;
    // Only the selected request may be completed; unrelated requests stay pending.
    const linkedRequest = role === "station" && d.reportRequestId
      ? state.reportRequests.find((request) => request.id === d.reportRequestId && request.station === station && request.status === "pending")
      : null;
    if (role === "station" && d.reportRequestId && !linkedRequest) {
      return toast("This request is no longer pending. Choose another request or General report.");
    }
    const vehicle = state.vehicles.find((item) => item.id === id);
    if (!vehicle || (role !== "admin" && (role !== "station" || !station ||
        String(vehicle.station || "").toLowerCase() !== String(station).toLowerCase()))) {
      return toast("This vehicle is no longer available for this report.");
    }
    const requestedStatus = d.vehicleStatus;
    if (requestedStatus && (!["Active", "Maintenance"].includes(requestedStatus) || vehicle.status === "Disposed")) {
      return toast("This status change is no longer available. Reopen the report to check the current status.");
    }
    if (requestedStatus === "Maintenance" && !repairStageLabel(d.repairStage)) {
      return toast("Choose Ongoing repair or Pending repair for the unserviceable vehicle.");
    }
    const warning = odometerWarning(id, d.date, d.odometer);
    if (warning && !window.confirm(warning)) return;
    d.vehicleStatus = requestedStatus || vehicle.status || "Active";
    const stage = requestedStatus ? d.repairStage : vehicle.repairStage;
    if (d.vehicleStatus === "Maintenance" && repairStageLabel(stage)) d.repairStage = stage;
    else delete d.repairStage;
    if (!linkedRequest) delete d.reportRequestId;
    d.id = crypto.randomUUID();
    d.vehicleId = id;
    d.photo = window.repairPhotoData || null;
    const damage = confirmedDamage();
    if (damage) Object.assign(d, damage);
    // Photos are large, so check for space before changing any record.
    const unsupported = d.photo && !/^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(d.photo);
    if (unsupported) return toast("The receipt photo type is not supported. Choose a JPG or PNG.");
    try {
      if (!FleetwiseServer.online) localStorage.setItem(KEY + "-space-check", JSON.stringify(d));
      localStorage.removeItem(KEY + "-space-check");
    } catch {
      return toast("This browser's storage is full. Remove the photo and try again.");
    }
    window.repairPhotoData = null;
    damageCheck = null;
    d.createdAt = new Date().toISOString();
    d.submittedByRole = role;
    if (role === "station") {
      // These fields let the admin bell flag and track this new station submission.
      d.submittedByStation = station;
      d.adminReadAt = null;
    } else d.adminReadAt = d.createdAt;
    reportSubmitted = true;
    if (requestedStatus) {
      vehicle.status = requestedStatus;
      if (d.repairStage) vehicle.repairStage = d.repairStage;
      else delete vehicle.repairStage;
    }
    state.repairs.push(d);
    if (linkedRequest) {
      linkedRequest.status = "complete";
      linkedRequest.completedAt = d.createdAt;
      linkedRequest.reportId = d.id;
    }
    save();
    closeModal();
    toast("Maintenance report saved.");
    if (role === "admin") showDetail(id);
  };
}
// The damage photo being reviewed in the open report form.
let damageCheck = null;
// Let the AI suggest damage, then save only what the person confirms.
function wireDamageCheck() {
  const camera = document.getElementById("damageCamera");
  const file = document.getElementById("damageFile");
  const takeButton = document.getElementById("takeDamagePhoto");
  const chooseButton = document.getElementById("chooseDamagePhoto");
  const status = document.getElementById("damageStatus");
  const canvas = document.getElementById("damageCanvas");
  const results = document.getElementById("damageResults");
  const setBusy = (busy) => { takeButton.disabled = chooseButton.disabled = busy; };
  const removePhoto = () => {
    damageCheck = null;
    canvas.classList.add("hidden");
    results.classList.add("hidden");
    status.textContent = "Take a close-up of the damaged part.";
    takeButton.focus();
  };
  takeButton.onclick = () => camera.click();
  chooseButton.onclick = () => file.click();
  [camera, file].forEach((input) => input.addEventListener("change", async () => {
    const image = input.files[0];
    input.value = "";
    if (!image) return;
    setBusy(true);
    damageCheck = null;
    results.classList.add("hidden");
    let photo;
    try {
      photo = await createImageBitmap(image);
    } catch {
      status.textContent = "This image could not be opened. Choose a JPG or PNG photo.";
      setBusy(false);
      return;
    }
    const scale = Math.min(1, 1000 / Math.max(photo.width, photo.height));
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    canvas.getContext("2d").drawImage(photo, 0, 0, canvas.width, canvas.height);
    canvas.classList.remove("hidden");
    const check = { photo, findings: [] };
    let message = "";
    try {
      const found = await FleetwiseDamage.detect(canvas, (text) => { status.textContent = text; });
      check.findings = found.map((item, index) => ({ ...item, number: index + 1 }));
      message = found.length ? "Uncheck anything that is wrong, then add it to the report." : "No damage found. The AI can miss damage, so check the vehicle yourself.";
    } catch (error) {
      console.error("Damage check failed", error);
      message = "The AI could not run. Check your internet connection and try again. The photo is still attached.";
    }
    // The form may have been closed while the AI was working.
    if (!canvas.isConnected) return;
    setBusy(false);
    damageCheck = check;
    status.textContent = message;
    results.innerHTML = check.findings.map((item) => `<label class="damage-item"><input type="checkbox" value="${item.number}" ${item.sure ? "checked" : ""}><b>${item.number}. ${item.label}</b><span class="tag ${item.sure ? "bad" : "warn"}">${item.sure ? "Likely" : "Possible"} · ${Math.round(item.score * 100)}%</span></label>`).join("") +
      `<div class="photo-actions">${check.findings.length ? '<button type="button" id="addDamage" class="btn primary">Add to report</button>' : ""}<button type="button" id="removeDamage" class="btn secondary">Remove photo</button></div>`;
    results.classList.remove("hidden");
    const redraw = () => FleetwiseDamage.drawBoxes(canvas, photo, confirmedFindings());
    results.querySelectorAll("input").forEach((box) => box.addEventListener("change", redraw));
    // Show every suggestion first, including the ones still waiting for confirmation.
    FleetwiseDamage.drawBoxes(canvas, photo, check.findings);
    document.getElementById("removeDamage").onclick = removePhoto;
    const addButton = document.getElementById("addDamage");
    if (addButton) addButton.onclick = addDamageToReport;
  }));
}
function confirmedFindings() {
  if (!damageCheck) return [];
  const checked = new Set([...document.querySelectorAll("#damageResults input:checked")].map((box) => Number(box.value)));
  return damageCheck.findings.filter((item) => checked.has(item.number));
}
// For example: "2 dents" becomes "Dent (2)".
function damageSummary(labels) {
  const counts = new Map();
  labels.forEach((label) => counts.set(label, (counts.get(label) || 0) + 1));
  return [...counts].map(([label, count]) => (count > 1 ? `${label} (${count})` : label)).join(", ");
}
function addDamageToReport() {
  const labels = confirmedFindings().map((item) => item.label);
  if (!labels.length) return toast("Check at least one damage first.");
  const form = document.getElementById("repairForm");
  const description = form.elements.description;
  const line = "Visible damage: " + damageSummary(labels) + ".";
  // Adding again replaces the earlier damage line instead of repeating it.
  const rest = description.value.split("\n").filter((text) => !text.startsWith("Visible damage: ")).join("\n").trim();
  description.value = rest ? line + "\n" + rest : line;
  form.elements.category.value = labels.every((label) => label === "Flat tire") ? "Tires" : "Body / exterior";
  updateRepairCategoryField();
  [description, form.elements.category].forEach((field) => field.classList.add("ocr-filled"));
  toast("Damage added to the description.");
}
function confirmedDamage() {
  if (!damageCheck) return null;
  const findings = confirmedFindings();
  const canvas = document.getElementById("damageCanvas");
  FleetwiseDamage.drawBoxes(canvas, damageCheck.photo, findings);
  return {
    damagePhoto: canvas.toDataURL("image/jpeg", 0.65),
    damageFindings: findings.map(({ label, score }) => ({ label, score: Math.round(score * 100) })),
  };
}
// Turn OCR output into likely repair values. Every autofilled field remains editable.
function autofillRepairFromText(text) {
  const form = document.getElementById("repairForm");
  const fill = (name, value) => { const field = form.querySelector(`[name="${name}"]`); if (field && value) { field.value = value; field.classList.add("ocr-filled"); } };
  const isoDate = (() => {
    let m = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
    if (m) return `${m[1]}-${m[2].padStart(2,"0")}-${m[3].padStart(2,"0")}`;
    m = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
    if (!m) return "";
    let a=Number(m[1]), b=Number(m[2]), month=a>12?b:a, day=a>12?a:b;
    if (b>12) { month=a; day=b; }
    return `${m[3]}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
  })();
  fill("date", isoDate);
  const odo = text.match(/(?:odometer|mileage|\bodo\b)\D{0,15}([\d,]{4,})\s*(?:km)?/i);
  if (odo) fill("odometer", odo[1].replace(/,/g,""));
  const costMatch = text.match(/(?:grand\s+total|amount\s+due|total\s+amount|total)\D{0,24}(?:PHP|₱|P)?\s*([\d,]+(?:\.\d{2})?)/i) || text.match(/(?:PHP|₱)\s*([\d,]+(?:\.\d{2})?)/i);
  if (costMatch) fill("cost", costMatch[1].replace(/,/g,""));
  const category = /brake|pad|rotor/i.test(text) ? "Brakes" : /engine|spark|coolant/i.test(text) ? "Engine" : /tire|tyre|wheel/i.test(text) ? "Tires" : /battery|electrical|alternator|wiring/i.test(text) ? "Electrical" : /oil|preventive|periodic|scheduled maintenance/i.test(text) ? "Preventive maintenance" : /body|paint|bumper/i.test(text) ? "Body / exterior" : "";
  if (category) {
    fill("category", category);
    // OCR can change the dropdown too, so keep the extra box in sync.
    updateRepairCategoryField();
  }
  const lines = text.split(/\n+/).map((line)=>line.trim()).filter((line)=>line.length>4 && /repair|replace|service|maintenance|brake|engine|oil|tire|battery|labor|change/i.test(line) && !/total|vat|invoice|receipt|thank you/i.test(line));
  const description = lines.slice(0,3).join("; ") || text.replace(/\s+/g," ").slice(0,350);
  fill("description", description);
}
// Downsize phone photos so localStorage can keep the attachment with its report.
async function compressReceiptImage(file) {
  if (!window.createImageBitmap || !document.createElement("canvas").toBlob) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob || file), "image/jpeg", 0.72));
  } catch { return file; }
}
function showDetail(id) {
  let v = state.vehicles.find((x) => x.id === id);
  if (!v) return;
  let rr = state.repairs
    .filter((r) => r.vehicleId === id)
    .sort((a, b) => b.date.localeCompare(a.date));
  modal(
    esc(v.name || v.make + " " + v.model),
    `${esc(v.plate || "No plate")} · ${esc(v.type)} · ${esc(v.station || "No station assigned")}`,
    `<div class="form"><div class="detail-cards"><div class="detail-card"><small>Acquisition</small><b>${esc(v.acquisition || "—")}</b></div><div class="detail-card"><small>Useful life</small><b>${esc(v.usefulLife || "—")} years</b></div><div class="detail-card"><small>Repairs this year</small><b>${money(yrSpend(id))}</b></div></div><div style="font-size:13px;color:var(--muted);margin-bottom:15px">Acquired ${esc(v.acquired || "date not set")} · Estimated replacement ${v.replacementCost ? money(v.replacementCost) : "not set"} · ${esc(v.notes || "No acquisition notes")}</div><div class="history"><h3>Repair history (${rr.length})</h3>${rr.length ? rr.map((r) => `<div class="history-item"><div><b>${esc(r.category || "Repair")}: ${esc(r.description)}</b><small>${esc(r.date)} · ${esc(r.odometer || "—")} km${r.funding ? ` · ${esc(r.funding)}` : ""} · ${esc(r.days || 0)} days out</small></div><b>${money(r.cost)}</b></div>`).join("") : '<div class="empty" style="padding:15px">No repair entries yet.</div>'}</div><div class="form-actions" style="justify-content:space-between"><button class="btn secondary" onclick="addRepair('${escId(id)}')">＋ Create maintenance report</button><div style="display:flex;gap:8px"><button class="btn secondary admin-only" onclick="editAsset('${escId(id)}')">Edit profile</button><button class="btn danger admin-only" onclick="deleteAsset('${escId(id)}')">Delete asset</button>${v.status !== "Disposed" ? `<button class="btn danger admin-only" onclick="disposeAsset('${escId(id)}')">Record disposal</button>` : ""}</div></div></div>`,
  );
  applyRole();
}
function editAsset(id) {
  if (role !== "admin")
    return toast("Administrator access is required to edit asset profiles.");
  let v = state.vehicles.find((x) => x.id === id);
  if (!v) return;
  modal(
    "Edit asset profile",
    "",
    `<form id="editForm" class="form"><div class="form-grid"><div class="field"><label>Asset name</label><input name="name" value="${esc(v.name)}" required></div><div class="field"><label>Plate / asset no.</label><input name="plate" value="${esc(v.plate || "")}"></div><div class="field"><label>Station / office</label><select name="station">${stationOptions(v.station)}</select></div><div class="field"><label for="assetEditStatus">Status</label><select id="assetEditStatus" name="status"><option value="Active" ${v.status === "Active" ? "selected" : ""}>Serviceable</option><option value="Maintenance" ${v.status === "Maintenance" ? "selected" : ""}>Unserviceable</option><option value="Disposed" ${v.status === "Disposed" ? "selected" : ""}>Disposed</option></select></div>${repairStageField(v.repairStage)}<div class="field"><label>Useful life (years)</label><input name="usefulLife" type="number" min="1" value="${esc(v.usefulLife)}"></div><div class="field"><label>Replacement estimate (₱)</label><input name="replacementCost" type="number" min="0" step="0.01" value="${esc(v.replacementCost || "")}"></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="showDetail('${escId(id)}')">Cancel</button><button class="btn primary">Save changes</button></div></form>`,
  );
  wireRepairStageField("assetEditStatus");
  document.getElementById("editForm").onsubmit = (e) => {
    e.preventDefault();
    const changes = Object.fromEntries(new FormData(e.target));
    if (changes.status === "Maintenance" && !repairStageLabel(changes.repairStage)) {
      return toast("Choose Ongoing repair or Pending repair for the unserviceable vehicle.");
    }
    if (plateTaken(changes.plate, id)) return toast("Another vehicle already has that plate number.");
    Object.assign(v, changes);
    if (v.status !== "Maintenance") delete v.repairStage;
    save();
    closeModal();
    toast("Asset profile updated.");
  };
}
function disposeAsset(id) {
  let v = state.vehicles.find((x) => x.id === id);
  if (!v || role !== "admin") return;
  modal(
    "Record asset disposal",
    "This moves the asset out of active inventory and keeps its full history.",
    `<form id="disposeForm" class="form"><div class="form-grid"><div class="field"><label>Turn-in / disposal date *</label><input name="disposedDate" type="date" required max="${localDateValue()}" value="${localDateValue()}"></div><div class="field"><label>Disposition type *</label><select name="disposition"><option>Turned in for disposal</option><option>Transferred</option><option>Sold</option><option>Written off</option></select></div><div class="field full"><label>Reference / notes</label><textarea name="disposalNotes" placeholder="Approval reference, condition, receiving office…"></textarea></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="showDetail('${escId(id)}')">Cancel</button><button class="btn danger">Record disposal</button></div></form>`,
  );
  document.getElementById("disposeForm").onsubmit = (e) => {
    e.preventDefault();
    Object.assign(v, Object.fromEntries(new FormData(e.target)));
    v.status = "Disposed";
    delete v.repairStage;
    save();
    closeModal();
    toast("Disposal recorded. Asset history retained.");
  };
}
// Permanently remove a mistaken asset entry and its attached repair records.
function deleteAsset(id) {
  if (role !== "admin") return toast("Only an administrator can delete a fleet asset.");
  const vehicle = state.vehicles.find((v) => v.id === id);
  if (!vehicle) return;
  if (!window.confirm(`Delete ${vehicle.plate || vehicle.name || "this asset"}, its repair reports, maintenance schedules, and forecast history? This cannot be undone.`)) return;
  state.vehicles = state.vehicles.filter((v) => v.id !== id);
  state.repairs = state.repairs.filter((r) => r.vehicleId !== id);
  state.maintenanceSchedules = state.maintenanceSchedules.filter((schedule) => schedule.vehicleId !== id);
  state.maintenanceScheduleHistory = state.maintenanceScheduleHistory.filter((entry) => entry.vehicleId !== id);
  state.maintenancePredictions = state.maintenancePredictions.filter((prediction) => prediction.vehicleId !== id);
  save();
  closeModal();
  toast("Asset and its repair records deleted.");
}
// Role restrictions and the active page each have their own visibility class.
function applyRole() {
  document
    .querySelectorAll(".admin-only")
    .forEach((x) => x.classList.toggle("role-hidden", role !== "admin"));
  document
    .querySelectorAll(".station-only")
    .forEach((x) => x.classList.toggle("role-hidden", role !== "station"));
  ["dashboard", "planning"].forEach((name) => document.querySelector(`[data-nav="${name}"]`).classList.toggle("role-hidden", role === "station"));
  document.getElementById("profileRole").textContent =
    role === "admin" ? "Administrator" : "Station staff";
  document.getElementById("profileName").textContent =
    role === "admin" ? "Fleet Administrator" : station || "Station Staff";
  document.getElementById("profileAvatar").textContent = role === "admin" ? "AD" : "ST";
  const fleetNavLabel = document.getElementById("fleetNavLabel");
  fleetNavLabel.textContent = role === "station" ? "My vehicles" : "Fleet inventory";
  fleetNavLabel.closest(".nav-item").title = fleetNavLabel.textContent;
}
function nav(name) {
  currentNav = name;
  if (role === "station" && name === "feedback") markStationNotificationsRead();
  const titles = {
    dashboard: "Fleet overview",
    vehicles: role === "station" ? "My vehicles" : "Fleet inventory",
    report: "Create report",
    reportHistory: "Report history",
    repairs: "Repairs & maintenance",
    planning: "Replacement planning",
    stations: "Stations & reports",
    stationDetail: selectedStationDetail || "Station details",
    adminNotifications: "Notifications",
    feedback: "Notifications",
  };
  const title = titles[name] || titles.dashboard;
  document.getElementById("pageTitle").textContent = title;
  document.getElementById("crumbPage").textContent = title;
  document
    .querySelectorAll(".nav-item[data-nav]")
    .forEach((n) => {
      // A station's own page still belongs to the Stations menu item.
      const active = n.dataset.nav === (name === "stationDetail" ? "stations" : name);
      n.classList.toggle("active", active);
      if (active) n.setAttribute("aria-current", "page");
      else n.removeAttribute("aria-current");
    });
  document.getElementById("tableTitle").textContent =
    name === "repairs"
      ? "Repair and maintenance history"
      : name === "planning"
        ? "Replacement planning watchlist"
        : "Fleet inventory";
  const stationCars = role === "station" && name === "vehicles";
  const special = name === "stations" || name === "stationDetail" || name === "adminNotifications" || name === "feedback" || name === "report" || name === "reportHistory";
  document.getElementById("inventorySection").classList.toggle("hidden", special || stationCars);
  document.getElementById("stationCarsPanel").classList.toggle("hidden", !stationCars);
  document.getElementById("stationCreatePanel").classList.toggle("hidden", name !== "report" || role !== "station");
  document.getElementById("stationHistoryPanel").classList.toggle("hidden", name !== "reportHistory" || role !== "station");
  document.getElementById("maintenanceSchedulePanel").classList.toggle("hidden", name !== "repairs");
  document.getElementById("stationsPanel").classList.toggle("hidden", name !== "stations" || role !== "admin");
  document.getElementById("predictiveMaintenancePanel").classList.toggle("hidden", name !== "planning" || role !== "admin");
  document.getElementById("stationDetailsPanel").classList.toggle("hidden", name !== "stationDetail" || role !== "admin");
  document.getElementById("adminNotificationsPanel").classList.toggle("hidden", name !== "adminNotifications" || role !== "admin");
  document.getElementById("feedbackPanel").classList.toggle("hidden", name !== "feedback" || role !== "station");
  // Dashboard metrics and fleet overview belong only on the dashboard tab.
  const isAdminDashboard = role === "admin" && name === "dashboard";
  document.querySelector(".metric-grid").classList.toggle("hidden", !isAdminDashboard);
  document.querySelector(".overview").classList.toggle("hidden", !isAdminDashboard);
  // Keep the quick asset action on the dashboard and fleet inventory pages only.
  const canAddVehicleHere = role === "admin" && (name === "dashboard" || name === "vehicles");
  document.getElementById("addVehicleBtn").classList.toggle("hidden", !canAddVehicleHere);
  document.querySelector(".heading").classList.toggle("hidden", role === "station" && name === "feedback");
  // Start every page at its heading instead of hiding it behind the top bar.
  window.scrollTo(0, 0);
  render();
}
document
  .querySelectorAll("[data-nav]")
  .forEach((b) => b.addEventListener("click", () => nav(b.dataset.nav)));
document.getElementById("addVehicleBtn").onclick = addVehicle;
document.getElementById("searchInput").oninput = render;
document.getElementById("stationCarSearch").oninput = renderStationCars;
document.getElementById("stationHistoryDateFilter").addEventListener("change", renderStationReportHistory);
document.getElementById("startMaintenanceReport").onclick = () => {
  const id = document.getElementById("reportCarSelect").value;
  if (id) addRepair(id); else toast("No cars are assigned to your station yet.");
};
document.querySelectorAll("[data-car-filter]").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll("[data-car-filter]").forEach((b) => b.classList.toggle("active", b === button));
  renderStationCars();
}));
document.getElementById("typeFilter").onchange = render;
document.getElementById("fleetStationFilter").onchange = render;
document.getElementById("statusFilter").onchange = render;
document.getElementById("repairPeriodFilter").onchange = render;
document.getElementById("costPeriod").onchange = render;
["mouseover", "focusin", "click"].forEach((type) => document.getElementById("costChart").addEventListener(type, selectCostMonth));
document.getElementById("maintenanceScheduleForm").addEventListener("submit", saveMaintenanceSchedule);
document.getElementById("scheduleVehicle").addEventListener("change", updateScheduleOdometerReference);
document.getElementById("scheduleStation").addEventListener("change", () => updateMaintenanceScheduleVehicleOptions());
document.getElementById("maintenanceScheduleStationFilter").addEventListener("change", () => {
  updateMaintenanceScheduleVehicleFilterOptions(document.getElementById("maintenanceScheduleVehicleFilter").value);
  renderMaintenanceSchedule();
});
document.getElementById("maintenanceScheduleVehicleFilter").addEventListener("change", renderMaintenanceSchedule);
document.getElementById("stationDetailsRepairVehicleFilter").addEventListener("change", renderSelectedStationDetails);
document.getElementById("scheduleIntervalType").addEventListener("change", updateScheduleIntervalFields);
document.getElementById("cancelScheduleEdit").addEventListener("click", cancelMaintenanceScheduleEdit);
document.querySelectorAll("[data-schedule-filter]").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll("[data-schedule-filter]").forEach((item) => item.classList.toggle("active", item === button));
  renderMaintenanceSchedule();
}));
updateScheduleIntervalFields();
document.getElementById("alertsBtn").onclick = () => nav(role === "station" ? "feedback" : "adminNotifications");
// Below 1200px the menu slides in from the left; wider screens show it in the top bar.
function setNavOpen(isOpen) {
  const shell = document.getElementById("appShell");
  const toggle = document.getElementById("navToggle");
  const wasOpen = shell.classList.contains("nav-open");
  shell.classList.toggle("nav-open", isOpen);
  toggle.setAttribute("aria-expanded", String(isOpen));
  document.body.style.overflow = isOpen ? "hidden" : "";
  if (isOpen) document.querySelector(".nav-item.active, .nav-item:not(.role-hidden)")?.focus();
  else if (wasOpen) toggle.focus();
}
document.getElementById("navToggle").addEventListener("click", () => setNavOpen(true));
document.getElementById("navBackdrop").addEventListener("click", () => setNavOpen(false));
document.querySelectorAll(".nav-item[data-nav]").forEach((item) => item.addEventListener("click", () => setNavOpen(false)));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.getElementById("appShell").classList.contains("nav-open")) setNavOpen(false);
});
window.matchMedia("(min-width: 1200px)").addEventListener("change", (event) => {
  if (event.matches) setNavOpen(false);
});
// The profile button opens account actions; outside clicks and Escape close them.
document.getElementById("profileMenuToggle").addEventListener("click", (event) => {
  event.stopPropagation();
  const panel = document.getElementById("profileMenuPanel");
  setProfileMenuOpen(panel.hidden);
});
document.addEventListener("click", (event) => {
  if (!event.target.closest("#profileMenu")) setProfileMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !document.getElementById("profileMenuPanel").hidden) {
    setProfileMenuOpen(false);
    document.getElementById("profileMenuToggle").focus();
  }
});
document.getElementById("settingsBtn").onclick = () => {
  setProfileMenuOpen(false);
  // Everyone can choose colors. Fleet warning information stays with the administrator.
  const fleetSettings = role === "admin" ? `<section class="settings-thresholds"><h3>Replacement warnings</h3><div class="detail-cards"><div class="detail-card"><small>Repair spend warning</small><b>75% of new cost</b></div><div class="detail-card"><small>High risk</small><b>100% of new cost</b></div><div class="detail-card"><small>Life warning</small><b>1 year remaining</b></div></div></section>` : "";
  modal(
    "Settings",
    "",
    `<div class="form"><section class="appearance-settings" aria-labelledby="appearanceTitle"><h3 id="appearanceTitle">Appearance</h3><div class="field"><label for="appearanceTheme">Color mode</label><select id="appearanceTheme" aria-describedby="appearanceStatus"><option value="light">Light mode</option><option value="dark">Dark mode</option></select></div><p id="appearanceStatus" class="appearance-status" role="status">Changes apply immediately and are remembered in this browser.</p></section>${fleetSettings}<div class="form-actions">${FleetwiseServer.online ? '<button type="button" class="btn secondary" onclick="openChangePassword()">Change password</button>' : ""}<button class="btn primary" onclick="closeModal()">Done</button></div></div>`,
  );
  const themeSelector = document.getElementById("appearanceTheme");
  themeSelector.value = window.FleetwiseTheme.get();
  themeSelector.addEventListener("change", () => {
    const saved = window.FleetwiseTheme.set(themeSelector.value);
    document.getElementById("appearanceStatus").textContent = saved
      ? `${themeSelector.value === "dark" ? "Dark" : "Light"} mode saved for this browser.`
      : "Mode changed for this visit. Your browser could not save the preference.";
  });
};
document.getElementById("stationInboxToggle").addEventListener("click", () => setStationInboxOpen(!isStationInboxOpen()));
document.getElementById("stationInboxClose").addEventListener("click", () => setStationInboxOpen(false));
document.getElementById("stationInboxWidget").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isStationInboxOpen()) {
    event.stopPropagation();
    setStationInboxOpen(false);
  }
});
document.getElementById("stationInboxForm").addEventListener("submit", sendStationInboxReply);
const stationInboxInput = document.getElementById("stationInboxInput");
stationInboxInput.addEventListener("input", () => stationInboxInput.setCustomValidity(""));
stationInboxInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    stationInboxInput.form.requestSubmit();
  }
});
document.getElementById("stationInboxClearQuote").addEventListener("click", () => {
  stationInboxReplyId = "";
  renderStationInboxComposer();
  stationInboxInput.focus();
});
document.getElementById("adminChatToggle").addEventListener("click", () => setAdminChatOpen(!isAdminChatOpen()));
document.getElementById("adminChatClose").addEventListener("click", () => setAdminChatOpen(false));
document.getElementById("adminChatWidget").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isAdminChatOpen()) {
    event.stopPropagation();
    setAdminChatOpen(false);
  }
});
document.getElementById("adminChatStation").addEventListener("change", (event) => {
  if (role !== "admin" || !isAdminChatOpen()) return;
  adminChatStation = event.target.value;
  markStationRepliesRead(adminChatStation);
  render();
});
const stationChatForm = document.getElementById("stationChatForm");
const stationChatInput = document.getElementById("stationChatInput");
stationChatInput.addEventListener("input", () => stationChatInput.setCustomValidity(""));
stationChatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const recipient = stationChatForm.dataset.station;
  if (role !== "admin" || !isAdminChatOpen() || recipient !== adminChatStation || !state.stations.includes(recipient)) return;
  const message = stationChatInput.value.trim();
  if (!message || message.length > 2000) {
    stationChatInput.setCustomValidity(message ? "Keep your message within 2,000 characters." : "Write a message before sending.");
    stationChatInput.reportValidity();
    return;
  }
  // Save to the same inbox so the station receives its usual notification.
  const createdAt = new Date().toISOString();
  state.feedback.push({ id: crypto.randomUUID(), station: recipient, message, date: createdAt.slice(0, 10), createdAt, readAt: null, adminSeenAt: null });
  stationChatInput.value = "";
  adminChatDrafts.delete(recipient);
  save();
  const history = document.getElementById("stationDetailsMessages");
  history.scrollTop = history.scrollHeight;
  stationChatInput.focus();
});
// The + card on the Stations page opens this form.
function openAddStation() {
  if (role !== "admin") return;
  modal("Add station", "", `<form id="stationForm" class="form"><div class="field"><label>Station or office name</label><input id="newStationName" required maxlength="60" placeholder="e.g. Station 05"></div>${FleetwiseServer.online ? '<div class="field"><label>Sign-in password (8 or more characters)</label><input name="password" type="password" required minlength="8" maxlength="200" autocomplete="new-password"></div>' : ""}<div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Add station</button></div></form>`);
  document.getElementById("stationForm").addEventListener("submit", addStation);
  document.getElementById("newStationName").focus();
}
// Give a station its sign-in password, or replace one it forgot.
function openStationPassword(index, changing = false) {
  const name = state.stations[index];
  if (role !== "admin" || !name) return;
  const hasPassword = state.stationsWithPassword?.includes(name);
  if (hasPassword && !changing) {
    modal("Station login", esc(name), `<div class="form"><div class="detail-cards"><div class="detail-card"><small>Username</small><b>${esc(stationLoginName(name))}</b></div><div class="detail-card"><small>Password</small><b>Already set</b></div></div><div class="form-actions"><button type="button" class="btn secondary" onclick="openStationPassword(${index}, true)">Change password</button><button type="button" class="btn primary" onclick="closeModal()">Done</button></div></div>`);
    return;
  }
  modal(hasPassword ? "Change station password" : "Set station password", `${esc(name)} · Username: ${esc(stationLoginName(name))}`, `<form id="stationPasswordForm" class="form"><div class="field"><label>New password (8 or more characters)</label><input name="password" type="password" required minlength="8" maxlength="200" autocomplete="new-password"></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Save password</button></div></form>`);
  document.getElementById("stationPasswordForm").onsubmit = (event) => {
    event.preventDefault();
    FleetwiseServer.setStationPassword(name, event.target.elements.password.value).then(() => {
      closeModal();
      render();
      toast(`Password saved for ${name}.`);
    }, (error) => toast(error.message));
  };
}
function openChangePassword() {
  modal("Change password", "", `<form id="passwordForm" class="form"><div class="field"><label>Current password</label><input name="current" type="password" required autocomplete="current-password"></div><br><div class="field"><label>New password (8 or more characters)</label><input name="password" type="password" required minlength="8" maxlength="200" autocomplete="new-password"></div><div class="form-actions"><button type="button" class="btn secondary" onclick="closeModal()">Cancel</button><button class="btn primary">Change password</button></div></form>`);
  document.getElementById("passwordForm").onsubmit = (event) => {
    event.preventDefault();
    const { current, password } = event.target.elements;
    FleetwiseServer.sync().then(() => FleetwiseServer.changePassword(current.value, password.value)).then(() => {
      alert("Password changed. Please sign in with your new password.");
      location.reload();
    }, (error) => toast(error.message));
  };
}
function addStation(event) {
  event.preventDefault();
  if (role !== "admin") return;
  const name = document.getElementById("newStationName").value.trim();
  if (!name) return;
  if (state.stations.some((s) => s.toLowerCase() === name.toLowerCase())) return toast("That station already exists.");
  if (state.stations.some((s) => stationLoginName(s) === stationLoginName(name))) return toast("This name would create a duplicate station login username.");
  if (FleetwiseServer.online) {
    FleetwiseServer.addStation(name, event.target.elements.password.value).then(({ username }) => {
      closeModal();
      render();
      toast(`Station added. Its username is ${username}.`);
    }, (error) => toast(error.message));
    return;
  }
  state.stations.push(name);
  closeModal();
  save();
  toast(`Station added. Station login username: ${stationLoginName(name)}; password: station123.`);
}
document.getElementById("reportMonth").value = localDateValue().slice(0, 7);
document.getElementById("makeMonthlyReport").addEventListener("click", () => generateReport("monthly"));
document.getElementById("makeStationReport").addEventListener("click", () => generateReport("station"));
applyRole();
render();
