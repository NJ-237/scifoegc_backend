/**
 * Copies the events bundled with the website (English and French) to Firestore.
 *   npm run seed                 adds events that Firestore does not have yet
 *   npm run seed -- --overwrite  also replaces existing ones, after saving a
 *                                backup of them in backups/
 * Expects the website in ../scifo-egc; set WEBSITE_DIR if it is elsewhere.
 */
const { db } = require("../src/firebase");
const { backUp, readBundledEvents } = require("./website");

async function main() {
  const overwrite = process.argv.includes("--overwrite");
  const events = db.collection("events");
  const snapshot = await events.get();
  const existing = new Map(snapshot.docs.map((doc) => [doc.id, doc.data()]));

  if (overwrite && existing.size) backUp(snapshot);

  for (const { id, ...event } of readBundledEvents()) {
    if (existing.has(id) && !overwrite) {
      console.log(`Skipped ${id}: already in Firestore`);
      continue;
    }
    const revision = (existing.get(id)?.revision ?? 0) + 1;
    await events.doc(id).set({ ...event, revision, updatedAt: new Date().toISOString() });
    console.log(`Saved ${id}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
