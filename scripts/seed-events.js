/**
 * Copies the events bundled with the website (English and French) to Firestore.
 *   npm run seed                 adds events that Firestore does not have yet
 *   npm run seed -- --overwrite  also replaces existing ones, after saving a
 *                                backup of them in backups/
 * Expects the website in ../scifo-egc; set WEBSITE_DIR if it is elsewhere.
 */
const fs = require("fs");
const path = require("path");
const { db } = require("../src/firebase");

const website = process.env.WEBSITE_DIR || path.join(__dirname, "../../scifo-egc");
const read = (file) => JSON.parse(fs.readFileSync(path.join(website, "src/locales", file), "utf8"));

async function main() {
  const overwrite = process.argv.includes("--overwrite");
  const french = read("default-events.fr.json");
  const bundled = read("default-events.json").map((event) => {
    const fr = french.find(({ id }) => id === event.id);
    return fr ? { ...event, translations: { fr } } : event;
  });

  const events = db.collection("events");
  const snapshot = await events.get();
  const existing = new Set(snapshot.docs.map((doc) => doc.id));

  if (overwrite && existing.size) {
    const folder = path.join(__dirname, "../backups");
    const file = path.join(folder, `events-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id })), null, 2));
    console.log(`Backup saved to ${file}`);
  }

  for (const event of bundled) {
    if (existing.has(event.id) && !overwrite) {
      console.log(`Skipped ${event.id}: already in Firestore`);
      continue;
    }
    await events.doc(event.id).set(event);
    console.log(`Saved ${event.id}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
