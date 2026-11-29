const fs = require('node:fs');
const path = require('node:path');
const { createFirestoreStore } = require('../store');

async function main() {
  const databasePath = path.resolve(
    process.env.SQLITE_DATABASE_PATH || path.join(__dirname, '..', 'tracker.db')
  );
  if (!fs.existsSync(databasePath)) {
    throw new Error(`SQLite database not found at ${databasePath}. Set SQLITE_DATABASE_PATH to its location.`);
  }

  const store = await createFirestoreStore();
  const result = await store.importFromSqlite(databasePath);
  console.log(
    `Migration complete: ${result.users} users, ${result.visits} visits, ` +
    `${result.routers} routers, ${result.admins} admins.` +
    (result.alreadyPresent ? ' Data was already present and matched.' : '')
  );
}

main().catch((error) => {
  console.error(`SQLite to Firestore migration failed: ${error.message}`);
  process.exitCode = 1;
});
