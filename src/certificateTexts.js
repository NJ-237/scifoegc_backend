const LANGUAGES = ["en", "fr"];
const BRAND = "SciFoEGC";

/** ABCDE12345 is easier to read and type as ABCDE-12345. */
const showCode = (code) => code.replace(/^(.{5})(.{5})$/, "$1-$2");

/** "18–20 November 2026". Dates are "2026-11-18", or empty while undecided. */
function formatDates({ startDate, endDate }, language) {
  const [start, end] = [startDate, endDate].map((text) => new Date(`${text}T00:00:00Z`));
  if (Number.isNaN(start.getTime())) return "";
  const formatter = new Intl.DateTimeFormat(language, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  return formatter.formatRange(start, Number.isNaN(end.getTime()) ? start : end);
}

/** Everything that is printed, in one language. Texts that were left empty in
 *  this language come from the other one. */
function certificateTexts({ design, code, name, event, siteUrl }, language) {
  const other = LANGUAGES.find((item) => item !== language);
  const pick = (get) => String(get(language) || get(other) || "").trim();
  const content = (key) => pick((item) => design.content[item][key]);
  const ofEvent = (key) => pick((item) => event.content?.[item]?.[key]);
  const page = `${siteUrl}/certificates`;
  return {
    title: content("title"),
    intro: content("intro"),
    body: content("body"),
    name,
    event: ofEvent("title"),
    details: [formatDates(event, language), ofEvent("location")].filter(Boolean).join("\n"),
    signatories: design.signatories.map(({ role, ...person }) => ({ ...person, role: pick((item) => role[item]) })),
    brand: BRAND,
    code: showCode(code),
    // After "#", so that the code is never sent to the web host or its logs.
    link: `${page}#${showCode(code)}`,
    address: page.replace(/^https?:\/\//, ""),
  };
}

module.exports = { LANGUAGES, certificateTexts };
