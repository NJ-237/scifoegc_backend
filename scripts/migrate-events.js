/**
 * Converts events saved in the old format (English fields at the top, French
 * under translations.fr, date as text) to the current one.
 *   npm run migrate             shows what would change
 *   npm run migrate -- --apply  saves a backup in backups/, then converts
 * Expects the website in ../scifo-egc; set WEBSITE_DIR if it is elsewhere.
 */
const { db } = require("../src/firebase");
const { saveRevision } = require("../src/revisions");
const { backUp, importFromWebsite } = require("./website");

async function main() {
  const apply = process.argv.includes("--apply");
  const { normalizeEvent } = await importFromWebsite("lib/eventShape.js");
  const events = db.collection("events");
  const snapshot = await events.get();
  const old = snapshot.docs.filter((doc) => !doc.data().content);

  if (!old.length) return console.log("Every event already has the current format.");
  if (apply) backUp(snapshot);

  for (const doc of old) {
    const { startDate, endDate, content } = normalizeEvent({ ...doc.data(), id: doc.id });
    console.log(`${doc.id}: "${content.en.title.trim()}" / "${content.fr.title.trim()}", ` +
      `${startDate || `date not understood: ${doc.data().date}`} to ${endDate}, ` +
      `${Object.keys(content.en).length} sections`);
    if (apply) {
      // Fails if someone saved the event since it was read.
      await saveRevision(db, doc.ref, 0, { startDate, endDate, content });
    }
  }
  console.log(apply ? "Converted." : "Nothing was changed. Add -- --apply to convert.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
