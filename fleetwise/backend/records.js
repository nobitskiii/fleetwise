// Reads and saves fleet records. Every rule about who may see or change what is enforced here,
// because anyone can edit the code running in their own browser.
const { query, transaction } = require("./db");

// A problem the user can fix; its message is safe to show them.
class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const notAllowed = () => new Problem("Your account cannot make that change.", 403);

// Name in app.js → its table and the column that links it. Vehicles come first because others point to them.
const collections = {
  vehicles: { table: "vehicles", link: "station", field: "station" },
  repairs: { table: "repairs", link: "vehicle_id", field: "vehicleId" },
  feedback: { table: "feedback", link: "station", field: "station" },
  reportRequests: { table: "report_requests", link: "station", field: "station" },
  maintenanceSchedules: { table: "maintenance_schedules", link: "vehicle_id", field: "vehicleId" },
  maintenanceScheduleHistory: { table: "maintenance_history", link: "vehicle_id", field: "vehicleId" },
  maintenancePredictions: { table: "maintenance_predictions", link: "vehicle_id", field: "vehicleId" },
  generatedReports: { table: "generated_reports" },
};
const order = Object.keys(collections);
const photoKinds = ["photo", "damagePhoto"];
const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// ---- Reading ----

async function currentVersion() {
  return Number((await query("SELECT version FROM change_counter"))[0].version);
}

// Everything this account may see, in the shape app.js uses.
async function visibleState(user) {
  const version = await currentVersion();
  const state = { stations: (await query("SELECT name FROM stations ORDER BY position")).map((row) => row.name) };
  for (const name of order) state[name] = (await query(`SELECT data FROM ${collections[name].table} ORDER BY position`)).map((row) => row.data);
  if (user.role === "admin") {
    // Lets the administrator see which stations can already log in. Passwords are never sent.
    state.stationsWithPassword = (await query("SELECT station FROM users WHERE role = 'station'")).map((row) => row.station);
    return { version, state };
  }

  const mine = (name) => same(name, user.station);
  const ownVehicles = new Set(state.vehicles.filter((vehicle) => mine(vehicle.station)).map((vehicle) => vehicle.id));
  state.stations = state.stations.filter(mine);
  state.repairs = state.repairs.filter((report) => ownVehicles.has(report.vehicleId) || (report.submittedByRole === "station" && mine(report.submittedByStation)));
  // A station still sees the vehicles named in its own past reports, even after a transfer.
  const reported = new Set(state.repairs.map((report) => report.vehicleId));
  state.vehicles = state.vehicles.filter((vehicle) => ownVehicles.has(vehicle.id) || reported.has(vehicle.id));
  for (const name of ["feedback", "reportRequests"]) state[name] = state[name].filter((item) => mine(item.station));
  for (const name of ["maintenanceSchedules", "maintenanceScheduleHistory"]) state[name] = state[name].filter((item) => ownVehicles.has(item.vehicleId));
  state.maintenancePredictions = [];
  state.generatedReports = [];
  return { version, state };
}

async function findPhoto(user, repairId, kind) {
  if (!photoKinds.includes(kind)) return null;
  const [row] = await query(
    "SELECT p.mime, p.bytes, r.data, v.station FROM photos p JOIN repairs r ON r.id = p.repair_id JOIN vehicles v ON v.id = r.vehicle_id WHERE p.repair_id = $1 AND p.kind = $2",
    [repairId, kind],
  );
  if (!row) return null;
  const submitted = row.data.submittedByRole === "station" && same(row.data.submittedByStation, user.station);
  return user.role === "admin" || same(row.station, user.station) || submitted ? row : null;
}

// ---- Checking ----

// Today in the Philippines, where the stations are.
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

function checkDate(value, label, { past = false } = {}) {
  if (value === undefined || value === null || value === "") return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new Problem(`${label} is not a valid date.`);
  if (past && value > today()) throw new Problem(`${label} cannot be in the future.`);
}
function checkNumber(value, label) {
  if (value === undefined || value === null || value === "") return;
  if (!["string", "number"].includes(typeof value) || !(Number(value) >= 0) || Number(value) > 1e12) throw new Problem(`${label} must be zero or more.`);
}
function checkText(value, label, limit) {
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || value.length > limit) throw new Problem(`${label} is too long.`);
}

async function checkRecord(run, name, id, data) {
  if (name === "vehicles") {
    for (const field of ["name", "make", "model", "plate", "station"]) checkText(data[field], "The vehicle's " + field, 200);
    checkText(data.notes, "The notes", 5000);
    if (!["Vehicle", "Motorcycle"].includes(data.type)) throw new Problem("Choose Vehicle or Motorcycle.");
    if (!["Active", "Maintenance", "Disposed"].includes(data.status)) throw new Problem("Choose a valid vehicle status.");
    checkText(data.repairStage, "The repair stage", 100);
    checkDate(data.acquired, "The date acquired", { past: true });
    checkDate(data.disposedDate, "The disposal date", { past: true });
    checkNumber(data.usefulLife, "Useful life");
    checkNumber(data.replacementCost, "The replacement cost");
    const plate = String(data.plate || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
    if (plate) {
      const [twin] = await run("SELECT 1 FROM vehicles WHERE id <> $1 AND lower(regexp_replace(data->>'plate', '[^A-Za-z0-9]', '', 'g')) = $2", [id, plate]);
      if (twin) throw new Problem("Another vehicle already has that plate number.", 409);
    }
  }
  if (name === "repairs") {
    checkDate(data.date, "The report date", { past: true });
    for (const [field, label] of [["cost", "The cost"], ["odometer", "The odometer"], ["days", "Days out of service"]]) checkNumber(data[field], label);
    checkText(data.category, "The category", 100);
    checkText(data.description, "The description", 5000);
    checkText(data.provider, "The service provider", 500);
    for (const field of ["vehicleStatus", "repairStage", "reportRequestId"]) checkText(data[field], "The vehicle status", 100);
    const findings = data.damageFindings;
    if (findings !== undefined && !(Array.isArray(findings) && findings.length <= 20 && findings.every((item) => isObject(item) && typeof item.label === "string" && item.label.length <= 40))) {
      throw new Problem("The damage results are not valid.");
    }
  }
  if (name === "maintenanceScheduleHistory") {
    checkDate(data.completedDate, "The completion date", { past: true });
    checkNumber(data.completedOdometer, "The odometer");
    for (const field of ["scheduleId", "vehicleName", "serviceName"]) checkText(data[field], "The service name", 500);
    checkText(data.notes, "The notes", 5000);
  }
  if (name === "maintenanceSchedules") {
    checkDate(data.nextDueDate, "The due date");
    checkNumber(data.nextDueOdometer, "The due odometer");
    checkDate(data.lastCompletedDate, "The last service date", { past: true });
    checkNumber(data.lastCompletedOdometer, "The last odometer");
  }
  if (name === "feedback") {
    checkText(data.message, "The message", 2000);
    for (const reply of data.replies || []) checkText(reply.message, "The reply", 2000);
  }
}

// ---- Station permissions ----

const pick = (source, fields) => Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]));

// Turn what a station asked for into only what a station may do. Returns null when there is nothing to save.
async function stationChange(run, user, name, id, existing, change) {
  const now = new Date().toISOString();
  const set = change.set;
  const ownVehicle = async (vehicleId) => {
    const [vehicle] = await run("SELECT station, data FROM vehicles WHERE id = $1", [String(vehicleId)]);
    if (!vehicle || !same(vehicle.station, user.station)) throw notAllowed();
    return vehicle.data;
  };

  if (name === "repairs") {
    // A resent report is already saved. Anything else would be editing history.
    if (existing) {
      if (existing.submittedByRole === "station" && same(existing.submittedByStation, user.station)) return null;
      throw notAllowed();
    }
    await ownVehicle(set.vehicleId);
    if (!set.date || !set.description || set.cost === undefined || set.cost === "") throw new Problem("Fill in the date, cost and description.");
    return {
      set: {
        ...pick(set, ["vehicleId", "date", "odometer", "category", "cost", "days", "description", "provider", "vehicleStatus", "repairStage", "reportRequestId", "photo", "damagePhoto", "damageFindings"]),
        id, createdAt: now, submittedByRole: "station", submittedByStation: user.station, adminReadAt: null,
      },
      unset: [],
    };
  }
  if (name === "maintenanceScheduleHistory") {
    if (existing) return null;
    await ownVehicle(set.vehicleId);
    return {
      set: {
        ...pick(set, ["scheduleId", "vehicleId", "vehicleName", "serviceName", "completedDate", "completedOdometer", "notes"]),
        id, completedAt: now, station: user.station, completedBy: user.station, completedByRole: "station", adminReadAt: null,
      },
      unset: [],
    };
  }
  if (!existing) throw notAllowed();
  if (name === "vehicles") {
    const vehicle = await ownVehicle(id);
    if (vehicle.status === "Disposed" || (set.status !== undefined && !["Active", "Maintenance"].includes(set.status))) throw notAllowed();
    return { set: pick(set, ["status", "repairStage"]), unset: change.unset.filter((field) => field === "repairStage") };
  }
  if (name === "maintenanceSchedules") {
    await ownVehicle(existing.vehicleId);
    return { set: pick(set, ["nextDueDate", "nextDueOdometer", "lastCompletedDate", "lastCompletedOdometer"]), unset: [] };
  }
  if (name === "reportRequests") {
    if (!same(existing.station, user.station)) throw notAllowed();
    if (set.status !== undefined && existing.status !== "pending") {
      if (existing.status === set.status) return null;
      throw new Problem("That report request is no longer pending.", 409);
    }
    if (set.status !== undefined && set.status !== "complete") throw notAllowed();
    return { set: pick(set, ["readAt", "status", "completedAt", "reportId"]), unset: [] };
  }
  if (name === "feedback") {
    if (!same(existing.station, user.station)) throw notAllowed();
    return { set: pick(set, ["readAt", "replies"]), unset: [] };
  }
  throw notAllowed();
}

// Two people may touch one conversation at once, so combine replies instead of replacing them all.
function combineReplies(user, saved, sent) {
  const replies = (Array.isArray(saved) ? saved : []).map((reply) => ({ ...reply }));
  for (const reply of Array.isArray(sent) ? sent : []) {
    if (!isObject(reply)) continue;
    const match = replies.find((item) => item.id === reply.id);
    if (match) {
      if (user.role === "admin" && reply.adminReadAt) match.adminReadAt ||= String(reply.adminReadAt);
    } else if (user.role === "station") {
      if (typeof reply.message !== "string" || !reply.message.trim() || !/^[\w-]{1,64}$/.test(reply.id)) throw new Problem("Write a reply before sending.");
      replies.push({ id: reply.id, message: reply.message, createdAt: new Date().toISOString(), adminReadAt: null, quoted: Boolean(reply.quoted) });
    }
  }
  return replies;
}

// ---- Saving ----

// Move pictures out of the record and leave their address behind.
function takePhotos(id, data, existing) {
  const photos = [];
  for (const kind of photoKinds) {
    const value = data[kind];
    if (value === undefined || value === null) continue;
    if (existing && value === existing[kind]) continue;
    const match = typeof value === "string" && value.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Problem("That photo type is not supported. Use a JPG or PNG.");
    photos.push({ kind, mime: match[1], bytes: Buffer.from(match[2], "base64") });
    data[kind] = `/api/photos/${id}/${kind}`;
  }
  return photos;
}

async function applyChange(run, user, change) {
  const { collection: name, id } = change;
  const { table, link, field } = collections[name];
  const [row] = await run(`SELECT data FROM ${table} WHERE id = $1`, [id]);
  const existing = row ? row.data : null;

  if (change.remove) {
    if (user.role !== "admin") throw notAllowed();
    await run(`DELETE FROM ${table} WHERE id = $1`, [id]);
    return;
  }
  let allowed = { set: { ...change.set }, unset: change.unset };
  if (user.role === "station") {
    allowed = await stationChange(run, user, name, id, existing, change);
    if (!allowed) return;
  }
  // Another person deleted it while this one was editing.
  if (!existing && change.edit) throw new Problem("That record was deleted by someone else.", 409);
  if (allowed.set.replies !== undefined) allowed.set.replies = combineReplies(user, existing?.replies, allowed.set.replies);

  const data = { ...existing, ...allowed.set, id };
  allowed.unset.forEach((key) => delete data[key]);
  await checkRecord(run, name, id, data);
  const photos = name === "repairs" ? takePhotos(id, data, existing) : [];

  const columns = ["id", "data"], values = [id, JSON.stringify(data)];
  if (link) {
    if (typeof data[field] !== "string" || !data[field]) throw new Problem("That record is missing its station or vehicle.");
    columns.push(link);
    values.push(data[field]);
  }
  await run(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES ($1, $2::jsonb${link ? ", $3" : ""}) ON CONFLICT (id) DO UPDATE SET data = $2::jsonb${link ? `, ${link} = $3` : ""}`,
    values,
  );
  for (const photo of photos) {
    await run(
      "INSERT INTO photos (repair_id, kind, mime, bytes) VALUES ($1, $2, $3, $4) ON CONFLICT (repair_id, kind) DO UPDATE SET mime = $3, bytes = $4",
      [id, photo.kind, photo.mime, photo.bytes],
    );
  }
}

// Refuse anything that is not shaped like a change before touching the database.
function readChanges(list) {
  if (!Array.isArray(list) || list.length > 2000) throw new Problem("Those changes could not be read.");
  const changes = list.map((item) => {
    const known = isObject(item) && Object.hasOwn(collections, item.collection) && typeof item.id === "string" && /^[\w-]{1,64}$/.test(item.id);
    if (!known || (!item.remove && !isObject(item.set))) throw new Problem("Those changes could not be read.");
    const unset = Array.isArray(item.unset) ? item.unset.filter((key) => typeof key === "string" && key !== "id") : [];
    return { collection: item.collection, id: item.id, remove: item.remove === true, edit: item.edit === true, set: item.set || {}, unset };
  });
  // Add parents before their children, and delete children before their parents.
  const rank = (change) => (change.remove ? order.length * 2 - order.indexOf(change.collection) : order.indexOf(change.collection));
  return changes.sort((a, b) => rank(a) - rank(b));
}

// Saves take turns, and each one tells every browser that something changed.
function saving(work) {
  return transaction(async (run) => {
    await run("UPDATE change_counter SET version = version + 1");
    return work(run);
  });
}

async function saveChanges(user, list) {
  const changes = readChanges(list);
  await saving(async (run) => {
    for (const change of changes) await applyChange(run, user, change);
  });
}

async function removeStation(name) {
  await saving(async (run) => {
    await run("UPDATE vehicles SET station = 'Unassigned', data = jsonb_set(data, '{station}', '\"Unassigned\"') WHERE station = $1", [name]);
    // Its account, messages and report requests are removed with it.
    await run("DELETE FROM stations WHERE name = $1", [name]);
  });
}

module.exports = { Problem, visibleState, currentVersion, findPhoto, saveChanges, saving, removeStation };
