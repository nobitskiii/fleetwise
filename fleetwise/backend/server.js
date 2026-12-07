// The Fleetwise server: sends the website to the browser and saves shared records.
const express = require("express");
const path = require("node:path");
const { openDatabase, query } = require("./db");
const accounts = require("./accounts");
const assistant = require("./assistant");
const { Problem, visibleState, currentVersion, findPhoto, saveChanges, saving, removeStation } = require("./records");

const published = process.env.NODE_ENV === "production";
const cookieName = "fleetwise_session";
const app = express();
app.disable("x-powered-by");
// The hosting service passes visitors along, so trust it for their real address.
if (published) app.set("trust proxy", 1);

app.use((request, response, next) => {
  response.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    // The page may only load from these places: itself, its libraries, and its font.
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "connect-src 'self' data: blob: https://cdn.jsdelivr.net",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join("; "),
  });
  if (published) response.set("Strict-Transport-Security", "max-age=15552000");
  next();
});

// ---- Every /api request ----

app.use("/api", (request, response, next) => {
  response.set("Cache-Control", "no-store");
  // Other websites cannot add this header, so they cannot make changes using a signed-in browser.
  if (request.method !== "GET" && request.get("X-Fleetwise") !== "1") throw new Problem("That request was not sent by Fleetwise.", 403);
  next();
});

app.get("/api/health", async (request, response) => {
  await query("SELECT 1");
  response.json({ status: "ok" });
});

function sessionToken(request) {
  const cookie = (request.get("Cookie") || "").split(/;\s*/).find((item) => item.startsWith(cookieName + "="));
  return cookie ? cookie.slice(cookieName.length + 1) : "";
}
const cookieOptions = { httpOnly: true, sameSite: "strict", secure: published, path: "/" };

// ---- Signing in ----

// Slow down password guessing: ten wrong tries pauses that account for 15 minutes.
const wrongTries = new Map();
const pauseMilliseconds = 15 * 60 * 1000;
function triesFor(key) {
  const entry = wrongTries.get(key);
  if (!entry || entry.until < Date.now()) return 0;
  return entry.count;
}
function countTry(key) {
  // Forget old entries so this list cannot grow forever.
  if (wrongTries.size > 5000) for (const [old, entry] of wrongTries) if (entry.until < Date.now()) wrongTries.delete(old);
  wrongTries.set(key, { count: triesFor(key) + 1, until: Date.now() + pauseMilliseconds });
}

app.post("/api/login", express.json({ limit: "10kb" }), async (request, response) => {
  const { username, password, role } = request.body || {};
  if ([username, password, role].some((value) => typeof value !== "string") || username.length > 100 || password.length > 200) throw new Problem("Enter your username and password.");
  const name = username.trim().toLowerCase();
  const accountKey = `${request.ip} ${name}`, addressKey = request.ip;
  if (triesFor(accountKey) >= 10 || triesFor(addressKey) >= 50) throw new Problem("Too many wrong tries. Wait 15 minutes, then try again.", 429);
  // Count before checking so many tries sent at once cannot slip through together.
  countTry(accountKey);
  countTry(addressKey);
  const result = await accounts.signIn(name, password, role);
  if (!result) throw new Problem("The username or password is wrong.", 401);
  wrongTries.delete(accountKey);
  response.cookie(cookieName, result.token, { ...cookieOptions, maxAge: accounts.sessionHours * 3600000 });
  response.json(result.user);
});

app.post("/api/logout", async (request, response) => {
  await accounts.signOut(sessionToken(request));
  response.clearCookie(cookieName, cookieOptions);
  response.json({});
});

// Everything below needs a signed-in account.
app.use("/api", async (request, response, next) => {
  request.user = await accounts.findSession(sessionToken(request));
  if (!request.user) throw new Problem("Please sign in.", 401);
  next();
});
app.use("/api", express.json({ limit: "12mb" }));

app.get("/api/me", (request, response) => response.json(request.user));

app.post("/api/password", async (request, response) => {
  const { current, next } = request.body || {};
  const problem = accounts.passwordProblem(next);
  if (problem) throw new Problem(problem);
  const key = `password ${request.user.username}`;
  if (triesFor(key) >= 10) throw new Problem("Too many wrong tries. Wait 15 minutes, then try again.", 429);
  countTry(key);
  if (typeof current !== "string" || current.length > 200 || !(await accounts.changeOwnPassword(request.user.username, current, next))) throw new Problem("Your current password is wrong.");
  wrongTries.delete(key);
  response.json({});
});

// ---- Fleet records ----

app.get("/api/state", async (request, response) => {
  if (Number(request.query.version) === (await currentVersion())) return response.status(204).end();
  response.json(await visibleState(request.user));
});

app.post("/api/changes", async (request, response) => {
  await saveChanges(request.user, request.body?.changes);
  response.json(await visibleState(request.user));
});

app.get("/api/photos/:repairId/:kind", async (request, response) => {
  const photo = await findPhoto(request.user, request.params.repairId, request.params.kind);
  if (!photo) throw new Problem("That photo could not be found.", 404);
  response.set("Cache-Control", "private, max-age=3600").type(photo.mime).send(Buffer.from(photo.bytes));
});

// ---- Assistant ----

// The free AI plan is limited, so each account may ask 30 questions before a 15-minute rest.
app.post("/api/assistant", async (request, response) => {
  const key = `assistant ${request.user.username}`;
  if (triesFor(key) >= 30) throw new Problem("That is a lot of questions. Wait 15 minutes, then try again.", 429);
  countTry(key);
  response.json(await assistant.answerQuestion(request.body));
});

app.use("/api/documents", (request, response, next) => {
  if (request.user.role !== "admin") throw new Problem("Your account cannot make that change.", 403);
  next();
});
app.get("/api/documents", async (request, response) => response.json(await assistant.listDocuments()));
app.post("/api/documents", async (request, response) => {
  await assistant.addDocument(request.body);
  response.json({});
});
app.delete("/api/documents/:id", async (request, response) => {
  await assistant.removeDocument(request.params.id);
  response.json({});
});

// ---- Stations (administrator only) ----

app.use("/api/stations", (request, response, next) => {
  if (request.user.role !== "admin") throw new Problem("Your account cannot make that change.", 403);
  next();
});

app.post("/api/stations", async (request, response) => {
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  if (!name || name.length > 60) throw new Problem("Enter a station name of up to 60 characters.");
  const username = accounts.stationLoginName(name);
  if (!username || name.toLowerCase() === "unassigned") throw new Problem("Choose a different station name.");
  const problem = accounts.passwordProblem(request.body.password);
  if (problem) throw new Problem(problem);
  await saving(async (run) => {
    const names = (await run("SELECT name FROM stations")).map((row) => row.name);
    const taken = names.some((other) => other.toLowerCase() === name.toLowerCase() || accounts.stationLoginName(other) === username);
    if (taken || username === "admin") throw new Problem("That station name or its sign-in name is already used.", 409);
    await run("INSERT INTO stations (name) VALUES ($1)", [name]);
    await accounts.setStationPassword(run, name, request.body.password);
  });
  response.json({ username });
});

app.post("/api/stations/:name/password", async (request, response) => {
  const problem = accounts.passwordProblem(request.body?.password);
  if (problem) throw new Problem(problem);
  const username = await saving(async (run) => {
    const [station] = await run("SELECT name FROM stations WHERE name = $1", [request.params.name]);
    if (!station) throw new Problem("That station could not be found.", 404);
    return accounts.setStationPassword(run, station.name, request.body.password);
  });
  response.json({ username });
});

app.delete("/api/stations/:name", async (request, response) => {
  await removeStation(request.params.name);
  response.json({});
});

app.use("/api", () => {
  throw new Problem("That address does not exist.", 404);
});

// ---- The website ----

// Only send the files the website needs. Settings, server code and records stay private.
const frontendRoot = path.resolve(__dirname, "..");
const frontendFiles = [
  "index.html",
  "styles.css",
  "theme.css",
  "theme.js",
  "sync.js",
  "auth.js",
  "app.js",
  "assistant.js",
  "reset-local-demo.js",
];
app.get("/", (request, response) => response.sendFile("index.html", { root: frontendRoot }));
for (const file of frontendFiles) {
  // Browsers check for a newer copy each time, so updates show up right away.
  const options = { root: frontendRoot, headers: { "Cache-Control": "no-cache" }, cacheControl: false };
  app.get("/" + file, (request, response) => response.sendFile(file, options));
}

// Explain problems people can fix; keep technical details in the server's own log.
app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  if (error instanceof Problem) return response.status(error.status).json({ message: error.message });
  if (error.type === "entity.too.large") return response.status(413).json({ message: "That file is too large. Try a smaller one." });
  if (error.code === "23503") return response.status(409).json({ message: "Its vehicle or station was deleted by someone else." });
  if (error.status >= 400 && error.status < 500) return response.status(error.status).json({ message: "That request could not be read." });
  console.error(error);
  response.status(500).json({ message: "Something went wrong on the server. Try again." });
});

(async () => {
  await openDatabase();
  await accounts.createFirstAccounts();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`Fleetwise is running at http://localhost:${port}`));
})().catch((error) => {
  console.error("Fleetwise could not start:", error.message);
  process.exit(1);
});
