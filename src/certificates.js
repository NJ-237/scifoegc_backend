const { randomBytes } = require("crypto");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { LANGUAGES, certificateTexts } = require("./certificateTexts");
const { drawCertificate, release } = require("./certificateDrawing");
const { validateId } = require("./events");
const httpError = require("./httpError");
const pictureToPdf = require("./pdf");
const { PRIVATE_PICTURE } = require("./pictures");
const { isObject, saveRevision } = require("./revisions");

const TEMPLATES = ["strata", "lattice", "classic", "picture"];
const NAME_FONTS = ["fraunces", "gelasio"];
const MAX_LOGOS = 4;
const MAX_SIGNATORIES = 3;
// One request is saved as a whole or not at all, which Firestore limits to 500.
const MAX_PER_REQUEST = 400;

// Letters that look like a number (I, L, O) are left out, and so is U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;

const createCode = () => Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte % 32]).join("");

/** Accepts codes typed with spaces, hyphens, small letters, or O for 0. */
function readCode(text) {
  const code = String(text).toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  const valid = code.length === CODE_LENGTH && [...code].every((letter) => ALPHABET.includes(letter));
  if (!valid) throw httpError(404, "Certificate not found.");
  return code;
}

function text(value, name, max) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) throw httpError(400, `The ${name} is not valid.`);
  return value.trim();
}

function number(value, name, min, max) {
  if (typeof value !== "number" || !(value >= min && value <= max)) {
    throw httpError(400, `The ${name} must be between ${min} and ${max}.`);
  }
  return value;
}

function list(value, name, max) {
  if (!Array.isArray(value) || value.length > max) throw httpError(400, `At most ${max} ${name} are allowed.`);
  return value;
}

/** Only pictures that the public cannot open are allowed on a certificate. */
function picture(value, name) {
  const chosen = text(value, name, 100);
  if (chosen && !PRIVATE_PICTURE.test(chosen)) throw httpError(400, `The ${name} must be uploaded for certificates.`);
  return chosen;
}

/** Where something goes on an uploaded design: x and y in percent, size in mm. */
const position = (value, name, smallest) => ({
  x: number(value?.x, `${name} position`, 0, 100),
  y: number(value?.y, `${name} position`, 0, 100),
  size: number(value?.size, `${name} size`, smallest, 40),
});

/** Keeps only the known fields. */
function validateSettings(body) {
  if (!isObject(body?.content?.en) || !isObject(body.content.fr)) {
    throw httpError(400, "The certificate needs English and French texts.");
  }
  if (!TEMPLATES.includes(body.template)) throw httpError(400, "This template does not exist.");
  if (!NAME_FONTS.includes(body.font)) throw httpError(400, "This typeface is not available.");
  if (!/^#[0-9a-f]{6}$/i.test(body.color)) throw httpError(400, "The colour is not valid.");
  const texts = ({ title, intro, body: statement }) => ({
    title: text(title, "title", 200),
    intro: text(intro, "introduction", 300),
    body: text(statement, "statement", 600),
  });
  const settings = {
    published: body.published === true,
    template: body.template,
    background: picture(body.background, "background picture"),
    color: body.color,
    font: body.font,
    name: position(body.name, "name", 2),
    // Phones cannot read smaller QR codes from paper.
    code: position(body.code, "code", 15),
    logos: list(body.logos, "logos", MAX_LOGOS).map((logo) => picture(logo, "logo")).filter(Boolean),
    signatories: list(body.signatories, "signatories", MAX_SIGNATORIES).map((person) => ({
      name: text(person?.name, "signatory", 150),
      image: picture(person?.image, "signature"),
      role: { en: text(person?.role?.en, "role", 200), fr: text(person?.role?.fr, "role", 200) },
    })),
    content: { en: texts(body.content.en), fr: texts(body.content.fr) },
  };
  if (settings.published && settings.template === "picture" && !settings.background) {
    throw httpError(400, "Choose the picture of your own design first.");
  }
  return settings;
}

// The characters that the fonts in assets/fonts can print: Latin with the letters
// of Cameroonian languages, Greek and Cyrillic. Others would become empty boxes.
const PRINTABLE = new RegExp("^[" + [
  "\\u0020-\\u007e\\u00a0-\\u017f\\u0181\\u0186\\u0189\\u018a\\u018e-\\u0190\\u0192\\u0197-\\u019a\\u019c\\u019d",
  "\\u01a0\\u01a1\\u01a9\\u01af-\\u01b1\\u01b3\\u01b4\\u01b7\\u01c4-\\u01f5\\u01f8-\\u021b\\u021e\\u021f\\u0226-\\u0233",
  "\\u0237\\u023a-\\u023e\\u0241\\u0242\\u0244-\\u0247\\u0253\\u0254\\u0256\\u0257\\u0259\\u025b\\u0265\\u0268\\u026f",
  "\\u0272\\u0275\\u0283\\u0289\\u028a\\u028c\\u0292\\u0294\\u0295\\u02b9-\\u02c0\\u02c6-\\u02cc\\u0300-\\u0304",
  "\\u0306-\\u030c\\u030f\\u0311-\\u0313\\u0315\\u031b\\u0323-\\u0329\\u032d-\\u0332\\u0384-\\u03ce\\u0400-\\u045f",
  "\\u0490-\\u04c2\\u04cf-\\u04d9\\u04dc-\\u04e9\\u04ee-\\u04f9\\u1e00-\\u1e97\\u1e9e\\u1ea0-\\u1ef9",
  "\\u2010-\\u2016\\u2018-\\u201e\\u2020-\\u2022\\u2026",
].join("") + "]*$");

function validateParticipant(person) {
  const name = text(person?.name, "name", 150).replace(/\s+/g, " ").normalize("NFC");
  const email = text(person?.email, "email address", 200);
  if (!name) throw httpError(400, "Every participant needs a name.");
  if (!PRINTABLE.test(name)) throw httpError(400, `The name ${name} has letters that cannot be printed.`);
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw httpError(400, `The email address of ${name} is not valid.`);
  return { name, email };
}

const identity = ({ name, email }) => `${name} ${email}`.normalize("NFC").toLowerCase();

const readLanguage = (value) => (LANGUAGES.includes(value) ? value : LANGUAGES[0]);

// The PDF is A4 at 254 dots per inch. The free server has 512 MB, so only one
// is drawn at a time, and no larger.
const PIXELS = { picture: 1800, thumbnail: 480, preview: 1100, pdf: 2970 };
let last = Promise.resolve();
function render(kind, certificate, language, readPicture) {
  const work = last.then(async () => {
    const texts = certificateTexts(certificate, language);
    const { canvas, width, height } = await drawCertificate(certificate.design, texts, PIXELS[kind], readPicture);
    const [pixelWidth, pixelHeight] = [canvas.width, canvas.height];
    const jpeg = await canvas.encode("jpeg", kind === "pdf" ? 92 : 85);
    release(canvas);
    if (kind !== "pdf") return jpeg;
    const title = [texts.title, texts.name].filter(Boolean).join(" – ");
    return pictureToPdf(jpeg, { pixelWidth, pixelHeight, width, height, title });
  });
  last = work.catch(() => {});
  return work;
}

/** Remembers the latest results, because people often open theirs again. */
function createCache(size) {
  const items = new Map();
  return {
    get(key, make) {
      const item = items.get(key) ?? make();
      items.delete(key);
      items.set(key, item);
      if (items.size > size) items.delete(items.keys().next().value);
      item.catch(() => items.delete(key));
      return item;
    },
  };
}

/**
 * certificates/<event ID> holds the design of an event's certificate, and
 * participants/<code> each person who may download it.
 */
function certificatesRouter({ db, adminOnly, siteUrl }) {
  const router = express.Router();
  const events = db.collection("events");
  const settings = db.collection("certificates");
  const participants = db.collection("participants");
  const pictures = db.collection("privatePictures");
  const parseBody = express.json({ limit: "200kb" });
  const finished = createCache(20);

  const files = createCache(6);
  const readPicture = (name) => files.get(name, async () => {
    const stored = (await pictures.doc(name.match(PRIVATE_PICTURE)[1]).get()).data();
    if (!stored) throw new Error(`The picture ${name} of a certificate is missing.`);
    return stored.data;
  });

  const toParticipant = (doc) => {
    const { name, email, createdAt } = doc.data();
    return { code: doc.id, name, email, createdAt };
  };
  const participantsOf = async (id) => (await participants.where("eventId", "==", id).get()).docs;

  async function existingEvent(id) {
    const snapshot = await events.doc(validateId(id)).get();
    if (!snapshot.exists) throw httpError(404, "Event not found.");
    return snapshot;
  }

  // Codes are far too long to guess, so this only stops useless requests.
  // Many participants can share one address, so found certificates are free.
  const lookupLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later." },
  });

  // Drawing is heavy work, but a whole conference may share one address.
  const renderLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 400,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Please try again later." },
  });

  async function findCertificate(typed) {
    const code = readCode(typed);
    const participant = (await participants.doc(code).get()).data();
    if (!participant) throw httpError(404, "Certificate not found.");
    const [design, event] = (await Promise.all([
      settings.doc(participant.eventId).get(),
      events.doc(participant.eventId).get(),
    ])).map((snapshot) => snapshot.data());
    if (!design?.published || !event) throw httpError(403, "This certificate is not available yet.");

    return { code, name: participant.name, eventId: participant.eventId, design, event };
  }

  /** What anyone with the code may know: enough to check a certificate. */
  router.get("/certificates/:code", lookupLimit, async (req, res) => {
    const { code, name, eventId, design, event } = await findCertificate(req.params.code);
    const inBoth = (field) => ({ en: event.content?.en?.[field] ?? "", fr: event.content?.fr?.[field] ?? "" });
    res.set("Cache-Control", "no-store").json({
      certificate: {
        code,
        name,
        event: { id: eventId, title: inBoth("title") },
        // An uploaded design is the same in every language.
        languages: design.template === "picture" ? LANGUAGES.slice(0, 1) : LANGUAGES,
      },
    });
  });

  /** The finished certificate. The design and the signatures on their own never
   *  leave the server, except to administrators. */
  for (const [kind, type] of [["picture", "image/jpeg"], ["pdf", "application/pdf"]]) {
    router.get(`/certificates/:code/${kind}`, lookupLimit, renderLimit, async (req, res) => {
      const language = readLanguage(req.query.language);
      const found = await findCertificate(req.params.code);
      const { code, name, design, event } = found;
      const key = JSON.stringify([kind, language, code, name, design.revision, event.revision]);
      const file = await finished.get(key, () => render(kind, { ...found, siteUrl }, language, readPicture));
      res.set({ "Cache-Control": "no-store", "Content-Type": type, "X-Content-Type-Options": "nosniff" }).send(file);
    });
  }

  router.get("/events/:id/certificate", adminOnly, async (req, res) => {
    const id = validateId(req.params.id);
    const { revision = 0, updatedAt, ...design } = (await settings.doc(id).get()).data() ?? {};
    res.json({ design: revision ? design : null, revision });
  });

  router.put("/events/:id/certificate", adminOnly, parseBody, async (req, res) => {
    const { id } = await existingEvent(req.params.id);
    const { revision, updatedAt, ...design } =
      await saveRevision(db, settings.doc(id), req.body?.revision, validateSettings(req.body?.design));
    res.json({ design, revision });
  });

  /** Shows a design that is still being edited, with an example name. */
  router.post("/events/:id/certificate/preview", adminOnly, parseBody, async (req, res) => {
    const event = (await existingEvent(req.params.id)).data();
    const design = validateSettings({ ...req.body?.design, published: false });
    const name = text(req.body?.name, "name", 150);
    const kind = req.body?.small === true ? "thumbnail" : "preview";
    const example = { design, event, name, code: "ABCDE12345", siteUrl };
    const file = await render(kind, example, readLanguage(req.body?.language), readPicture);
    res.set({ "Cache-Control": "no-store", "Content-Type": "image/jpeg" }).send(file);
  });

  router.get("/events/:id/participants", adminOnly, async (req, res) => {
    res.json({ participants: (await participantsOf(validateId(req.params.id))).map(toParticipant) });
  });

  /** People who are already on the list are skipped, so a list can be sent again. */
  router.post("/events/:id/participants", adminOnly, parseBody, async (req, res) => {
    const { id } = await existingEvent(req.params.id);
    const people = list(req.body?.participants, "participants per request", MAX_PER_REQUEST).map(validateParticipant);
    const known = new Set((await participantsOf(id)).map((doc) => identity(doc.data())));
    const createdAt = new Date().toISOString();
    const added = [];
    const batch = db.batch();
    for (const person of people) {
      if (known.has(identity(person))) continue;
      known.add(identity(person));
      const code = createCode();
      batch.create(participants.doc(code), { ...person, eventId: id, createdAt });
      added.push({ code, ...person, createdAt });
    }
    if (added.length) await batch.commit();
    res.status(201).json({ participants: added, skipped: people.length - added.length });
  });

  /** Corrects a name or address. The code stays the same. */
  router.put("/events/:id/participants/:code", adminOnly, parseBody, async (req, res) => {
    const ref = participants.doc(readCode(req.params.code));
    const person = validateParticipant(req.body);
    const current = (await ref.get()).data();
    if (current?.eventId !== req.params.id) throw httpError(404, "Participant not found.");
    await ref.update(person);
    res.json({ participant: { code: ref.id, ...person, createdAt: current.createdAt } });
  });

  router.post("/events/:id/participants/delete", adminOnly, parseBody, async (req, res) => {
    const codes = new Set(list(req.body?.codes, "participants per request", MAX_PER_REQUEST));
    const batch = db.batch();
    // Only people of this event can be removed here.
    const found = (await participantsOf(validateId(req.params.id))).filter(({ id }) => codes.has(id));
    found.forEach(({ id }) => batch.delete(participants.doc(id)));
    if (found.length) await batch.commit();
    res.status(204).end();
  });

  return router;
}

module.exports = certificatesRouter;
