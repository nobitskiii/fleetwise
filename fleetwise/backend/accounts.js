// Sign-in, sign-out and passwords.
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { query, transaction } = require("./db");

const scrypt = promisify(crypto.scrypt);
const sessionHours = 12;
const shortestPassword = 8;
const defaultStations = ["Central Office", "Station 01", "Station 02", "Station 03", "Station 04"];

// Keep in step with stationLoginName() in app.js.
function stationLoginName(name) {
  if (/^central office$/i.test(name)) return "central";
  const number = name.match(/^station\s*0*(\d+)$/i);
  return number ? "station" + number[1].padStart(2, "0") : name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return salt.toString("hex") + ":" + hash.toString("hex");
}

async function passwordMatches(password, saved) {
  const [salt, hash] = saved.split(":").map((part) => Buffer.from(part, "hex"));
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), hash);
}

function passwordProblem(password) {
  if (typeof password !== "string" || password.length < shortestPassword) return `Use at least ${shortestPassword} characters for the password.`;
  if (password.length > 200) return "That password is too long.";
  if (["admin123", "station123"].includes(password.toLowerCase())) return "That was the demo password. Choose a different one.";
  return "";
}

const fingerprint = (token) => crypto.createHash("sha256").update(token).digest("hex");
// Checked when a username does not exist, so a wrong name takes as long as a wrong password.
const decoyHash = hashPassword("no account uses this password");

async function signIn(username, password, role) {
  const [user] = await query("SELECT * FROM users WHERE username = $1 AND role = $2", [username, role]);
  const matches = await passwordMatches(password, user ? user.password_hash : await decoyHash);
  if (!user || !matches) return null;
  const token = crypto.randomBytes(32).toString("base64url");
  await query("DELETE FROM sessions WHERE expires_at < now()");
  await query("INSERT INTO sessions (token_hash, username, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [fingerprint(token), username, sessionHours]);
  return { token, user: { username, role: user.role, station: user.station } };
}

async function findSession(token) {
  if (!token) return null;
  const [user] = await query(
    "SELECT u.username, u.role, u.station FROM sessions s JOIN users u ON u.username = s.username WHERE s.token_hash = $1 AND s.expires_at > now()",
    [fingerprint(token)],
  );
  return user || null;
}

async function signOut(token) {
  if (token) await query("DELETE FROM sessions WHERE token_hash = $1", [fingerprint(token)]);
}

async function changeOwnPassword(username, current, next) {
  const [user] = await query("SELECT password_hash FROM users WHERE username = $1", [username]);
  if (!user || !(await passwordMatches(current, user.password_hash))) return false;
  await setPassword(username, next);
  return true;
}

// A new password signs the account out everywhere.
async function setPassword(username, password) {
  const hash = await hashPassword(password);
  await transaction(async (run) => {
    await run("UPDATE users SET password_hash = $2 WHERE username = $1", [username, hash]);
    await run("DELETE FROM sessions WHERE username = $1", [username]);
  });
}

// Give a station its sign-in account, or replace the password of the one it has.
async function setStationPassword(run, station, password) {
  const username = stationLoginName(station);
  await run(
    "INSERT INTO users (username, password_hash, role, station) VALUES ($1, $2, 'station', $3) ON CONFLICT (username) DO UPDATE SET password_hash = $2 WHERE users.station = $3",
    [username, await hashPassword(password), station],
  );
  await run("DELETE FROM sessions WHERE username = $1", [username]);
  return username;
}

// The very first start creates the stations and one administrator.
async function createFirstAccounts() {
  const [existing] = await query("SELECT 1 FROM users WHERE role = 'admin'");
  if (existing) return;
  const chosen = process.env.ADMIN_PASSWORD;
  if (process.env.NODE_ENV === "production" && !chosen) throw new Error("Set ADMIN_PASSWORD before publishing Fleetwise.");
  if (chosen && passwordProblem(chosen)) throw new Error("ADMIN_PASSWORD: " + passwordProblem(chosen));
  const password = chosen || crypto.randomBytes(9).toString("base64url");
  const hash = await hashPassword(password);
  await transaction(async (run) => {
    for (const name of defaultStations) await run("INSERT INTO stations (name) VALUES ($1) ON CONFLICT DO NOTHING", [name]);
    await run("INSERT INTO users (username, password_hash, role) VALUES ('admin', $1, 'admin')", [hash]);
  });
  if (!chosen) console.log(`\nFirst start. Sign in as Administrator:\n  Username: admin\n  Password: ${password}\nWrite this down; it is shown only once. You can change it in Settings.\n`);
}

module.exports = { stationLoginName, passwordProblem, signIn, findSession, signOut, changeOwnPassword, setPassword, setStationPassword, createFirstAccounts, sessionHours };
