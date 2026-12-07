// Forgot the administrator password? Stop the server, then run: npm run reset-admin
const crypto = require("node:crypto");
const { openDatabase, closeDatabase } = require("./db");
const { setPassword, createFirstAccounts } = require("./accounts");

(async () => {
  await openDatabase();
  await createFirstAccounts();
  const password = crypto.randomBytes(9).toString("base64url");
  await setPassword("admin", password);
  console.log(`New administrator password: ${password}`);
  await closeDatabase();
})();
