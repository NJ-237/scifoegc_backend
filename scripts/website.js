/** Helpers shared by the scripts: the website's files, and backups. */
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const website = process.env.WEBSITE_DIR || path.join(__dirname, "../../scifo-egc");
const file = (name) => path.join(website, "src", name);

const readBundledEvents = () => JSON.parse(fs.readFileSync(file("locales/events.json"), "utf8"));
const importFromWebsite = (name) => import(pathToFileURL(file(name)));

function backUp(snapshot) {
  const folder = path.join(__dirname, "../backups");
  const target = path.join(folder, `events-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id })), null, 2));
  console.log(`Backup saved to ${target}`);
}

module.exports = { backUp, importFromWebsite, readBundledEvents };
