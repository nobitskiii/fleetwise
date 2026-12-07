// Keeps this browser and the shared database in step. Opening index.html straight from a folder has
// no server, so Fleetwise then works as a demo that saves in this browser only.
window.FleetwiseServer = (() => {
  const online = location.protocol !== "file:";
  const names = ["vehicles", "repairs", "feedback", "reportRequests", "maintenanceSchedules", "maintenanceScheduleHistory", "maintenancePredictions", "generatedReports"];
  const pollMilliseconds = 10000;
  const copy = (value) => JSON.parse(JSON.stringify(value));
  let version = 0;
  let saved = null; // The records as the server last sent them.
  let running = null;
  let runAgain = false;
  let redrawLater = false;

  async function api(method, address, body) {
    const response = await fetch("/api" + address, {
      method,
      headers: { "X-Fleetwise": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 204) return null;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.message || "The server could not be reached."), { status: response.status });
    return result;
  }

  // List what is different between two sets of records, field by field.
  function differences(before, after) {
    const changes = [];
    for (const collection of names) {
      const old = new Map(before[collection].map((item) => [item.id, item]));
      for (const item of after[collection]) {
        const match = old.get(item.id);
        old.delete(item.id);
        if (!match) {
          changes.push({ collection, id: item.id, set: copy(item) });
          continue;
        }
        const set = {}, unset = [];
        for (const key of Object.keys(item)) if (item[key] !== undefined && JSON.stringify(item[key]) !== JSON.stringify(match[key])) set[key] = copy(item[key]);
        for (const key of Object.keys(match)) if (item[key] === undefined) unset.push(key);
        if (Object.keys(set).length || unset.length) changes.push({ collection, id: item.id, set, unset, edit: true });
      }
      for (const id of old.keys()) changes.push({ collection, id, remove: true });
    }
    return changes;
  }

  function applyChanges(records, changes) {
    for (const change of changes) {
      const list = records[change.collection];
      const index = list.findIndex((item) => item.id === change.id);
      if (change.remove) {
        if (index >= 0) list.splice(index, 1);
      } else if (index >= 0) {
        Object.assign(list[index], change.set);
        (change.unset || []).forEach((key) => delete list[index][key]);
      } else if (!change.edit) list.push(change.set);
    }
  }

  // Update records in place, because an open form may still be holding one of them.
  function showRecords(records) {
    for (const collection of names) {
      const current = new Map(state[collection].map((item) => [item.id, item]));
      state[collection] = records[collection].map((item) => {
        const kept = current.get(item.id);
        if (!kept) return item;
        Object.keys(kept).forEach((key) => { if (!(key in item)) delete kept[key]; });
        return Object.assign(kept, item);
      });
    }
    state.stations = records.stations;
    state.stationsWithPassword = records.stationsWithPassword || [];
  }

  function receive(result, unsent) {
    version = result.version;
    saved = result.state;
    const records = copy(result.state);
    applyChanges(records, unsent);
    showRecords(records);
    redrawLater = true;
  }

  // Do not redraw the page under someone who is typing.
  function redraw() {
    if (!redrawLater || !role) return;
    const typing = document.activeElement?.matches("input, select, textarea");
    if (typing || document.getElementById("modalRoot").innerHTML) return;
    redrawLater = false;
    render();
  }

  function showStatus(text, problem = false) {
    const badge = document.querySelector(".live");
    badge.replaceChildren(Object.assign(document.createElement("span"), { className: "dot" }), " " + text);
    badge.classList.toggle("not-saved", problem);
  }

  async function exchange() {
    const sent = copy(state);
    const changes = differences(saved, sent);
    try {
      const result = changes.length ? await api("POST", "/changes", { changes }) : await api("GET", "/state?version=" + version);
      // Keep anything changed on this screen while the request was on its way.
      if (result) receive(result, differences(sent, state));
      showStatus("Saved");
    } catch (error) {
      if (error.status === 401) {
        saved = null;
        alert("Your sign-in has ended. Please sign in again.");
        location.reload();
      } else if (error.status >= 400 && error.status < 500) {
        // The server refused this change, so go back to what is really saved.
        receive(await api("GET", "/state"), []);
        showStatus("Saved");
        alert("That change was not saved. " + error.message);
      } else showStatus("Not saved yet. Reconnecting…", true);
    }
    redraw();
  }

  // Only one exchange runs at a time; a change made meanwhile is sent right after it.
  function sync() {
    if (!online || !saved) return Promise.resolve();
    if (running) {
      runAgain = true;
      return running;
    }
    running = exchange().catch(() => showStatus("Not saved yet. Reconnecting…", true)).finally(() => {
      running = null;
      if (runAgain) {
        runAgain = false;
        sync();
      }
    });
    return running;
  }

  // Load the shared records, then open the workspace.
  async function open(user) {
    receive(await api("GET", "/state"), []);
    redrawLater = false;
    window.fleetwiseOnLogin(user.role, user.station);
    showStatus("Saved");
  }

  if (online) {
    setInterval(() => { if (!document.hidden) sync(); }, pollMilliseconds);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
    window.addEventListener("beforeunload", (event) => {
      if (saved && differences(saved, state).length) event.preventDefault();
    });
  }

  return {
    online,
    sync,
    resume: async () => open(await api("GET", "/me")),
    login: async (username, password, chosenRole) => open(await api("POST", "/login", { username, password, role: chosenRole })),
    logout: async () => {
      await sync();
      await api("POST", "/logout").catch(() => {});
      location.reload();
    },
    ask: (question, previous) => api("POST", "/assistant", { question, previous }),
    documents: () => api("GET", "/documents"),
    addDocument: (title, pages) => api("POST", "/documents", { title, pages }),
    deleteDocument: (id) => api("DELETE", "/documents/" + encodeURIComponent(id)),
    changePassword: (current, next) => api("POST", "/password", { current, next }),
    addStation: (name, password) => api("POST", "/stations", { name, password }).then((result) => sync().then(() => result)),
    setStationPassword: (name, password) => api("POST", `/stations/${encodeURIComponent(name)}/password`, { password }).then(sync),
    deleteStation: (name) => sync().then(() => api("DELETE", "/stations/" + encodeURIComponent(name))).then(sync),
  };
})();
