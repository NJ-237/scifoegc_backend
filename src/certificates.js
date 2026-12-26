const { randomBytes } = require("crypto");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { validateId } = require("./events");
const httpError = require("./httpError");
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

/** Where a text goes on an uploaded design: x and y in percent, size in mm. */
const position = (value, name) => ({
  x: number(value?.x, `${name} position`, 0, 100),
  y: number(value?.y, `${name} position`, 0, 100),
  size: number(value?.size, `${name} size`, 2, 40),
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
    background: text(body.background, "background picture", 500),
    color: body.color,
    font: body.font,
    name: position(body.name, "name"),
    code: position(body.code, "code"),
    logos: list(body.logos, "logos", MAX_LOGOS).map((logo) => text(logo, "logo", 500)).filter(Boolean),
    signatories: list(body.signatories, "signatories", MAX_SIGNATORIES).map((person) => ({
      name: text(person?.name, "signatory", 150),
      image: text(person?.image, "signature", 500),
      role: { en: text(person?.role?.en, "role", 200), fr: text(person?.role?.fr, "role", 200) },
    })),
    content: { en: texts(body.content.en), fr: texts(body.content.fr) },
  };
  if (settings.published && settings.template === "picture" && !settings.background) {
    throw httpError(400, "Choose the picture of your own design first.");
  }
  return settings;
}

function validateParticipant(person) {
  const name = text(person?.name, "name", 150).replace(/\s+/g, " ");
  const email = text(person?.email, "email address", 200);
  if (!name) throw httpError(400, "Every participant needs a name.");
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw httpError(400, `The email address of ${name} is not valid.`);
  return { name, email };
}

const identity = ({ name, email }) => `${name} ${email}`.normalize("NFC").toLowerCase();

/**
 * certificates/<event ID> holds the design of an event's certificate, and
 * participants/<code> each person who may download it.
 */
function certificatesRouter({ db, adminOnly }) {
  const router = express.Router();
  const events = db.collection("events");
  const settings = db.collection("certificates");
  const participants = db.collection("participants");
  const parseBody = express.json({ limit: "200kb" });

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

  router.get("/certificates/:code", lookupLimit, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const code = readCode(req.params.code);
    const participant = (await participants.doc(code).get()).data();
    if (!participant) throw httpError(404, "Certificate not found.");
    const [design, event] = (await Promise.all([
      settings.doc(participant.eventId).get(),
      events.doc(participant.eventId).get(),
    ])).map((snapshot) => snapshot.data());
    if (!design?.published || !event) throw httpError(403, "This certificate is not available yet.");

    const { published, revision, updatedAt, ...shown } = design;
    const inBoth = (field) => ({ en: event.content?.en?.[field] ?? "", fr: event.content?.fr?.[field] ?? "" });
    res.json({
      certificate: {
        design: shown,
        participant: { code, name: participant.name },
        event: {
          id: participant.eventId,
          startDate: event.startDate ?? "",
          endDate: event.endDate ?? "",
          title: inBoth("title"),
          location: inBoth("location"),
        },
      },
    });
  });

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
