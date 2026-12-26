const express = require("express");
const httpError = require("./httpError");
const { isObject, saveRevision } = require("./revisions");

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const toEvent = (snapshot) => ({ ...snapshot.data(), id: snapshot.id });

function validateId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw httpError(400, "The event ID may only contain letters, numbers, hyphens and underscores.");
  }
  return id;
}

function validateDate(value, name) {
  if (value === undefined || value === "") return "";
  const valid = typeof value === "string" && DATE_PATTERN.test(value) &&
    new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value);
  if (!valid) throw httpError(400, `The ${name} must look like 2027-11-18.`);
  return value;
}

/** Keeps only the known fields. Dates may be empty while they are undecided. */
function validateEvent(body) {
  if (!isObject(body?.content?.en) || !isObject(body.content.fr)) {
    throw httpError(400, "The event needs English and French content.");
  }
  const { en, fr } = body.content;
  if (![en, fr].every(({ title }) => typeof title === "string" && title.trim())) {
    throw httpError(400, "The event needs a title in both languages.");
  }
  const startDate = validateDate(body.startDate, "start date");
  const endDate = validateDate(body.endDate, "end date") || startDate;
  if (endDate < startDate || (endDate && !startDate)) {
    throw httpError(400, "The event cannot end before it starts.");
  }
  return { startDate, endDate, content: { en, fr } };
}

function eventsRouter({ db, adminOnly }) {
  const router = express.Router();
  const events = db.collection("events");
  // Runs after the admin check. Firestore refuses documents above 1 MiB.
  const parseBody = express.json({ limit: "900kb" });

  router.get("/", async (req, res) => {
    const snapshot = await events.get();
    res.json({ events: snapshot.docs.map(toEvent) });
  });

  router.get("/:id", async (req, res) => {
    const snapshot = await events.doc(validateId(req.params.id)).get();
    if (!snapshot.exists) throw httpError(404, "Event not found.");
    res.json({ event: toEvent(snapshot) });
  });

  router.post("/", adminOnly, parseBody, async (req, res) => {
    const id = validateId(req.body?.id);
    const event = {
      ...validateEvent(req.body),
      revision: 1,
      updatedAt: new Date().toISOString(),
    };
    try {
      await events.doc(id).create(event);
    } catch (error) {
      // gRPC code 6 = ALREADY_EXISTS
      if (error.code === 6) throw httpError(409, `An event with the ID "${id}" already exists.`);
      throw error;
    }
    res.status(201).json({ event: { ...event, id } });
  });

  router.put("/:id", adminOnly, parseBody, async (req, res) => {
    const id = validateId(req.params.id);
    const event = validateEvent(req.body);
    const saved = await saveRevision(db, events.doc(id), req.body.revision, event);
    res.json({ event: { ...saved, id } });
  });

  router.delete("/:id", adminOnly, async (req, res) => {
    const id = validateId(req.params.id);
    const participants = await db.collection("participants").where("eventId", "==", id).limit(1).get();
    if (participants.docs.length) throw httpError(409, "This event has participants with a certificate.");
    await Promise.all([events.doc(id).delete(), db.collection("certificates").doc(id).delete()]);
    res.status(204).end();
  });

  return router;
}

module.exports = Object.assign(eventsRouter, { validateId });
