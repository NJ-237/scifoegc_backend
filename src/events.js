const express = require("express");
const httpError = require("./httpError");

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

const toEvent = (snapshot) => ({ ...snapshot.data(), id: snapshot.id });

function validateId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw httpError(400, "The event ID may only contain letters, numbers, hyphens and underscores.");
  }
  return id;
}

function validateEvent(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw httpError(400, "The event must be a JSON object.");
  }
  for (const field of ["title", "date"]) {
    if (typeof body[field] !== "string" || !body[field].trim()) {
      throw httpError(400, `The event needs a ${field}.`);
    }
  }
  const { _id, ...event } = body;
  return event;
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
    const event = validateEvent(req.body);
    const id = event.id ? validateId(event.id) : events.doc().id;
    try {
      await events.doc(id).create({ ...event, id });
    } catch (error) {
      // gRPC code 6 = ALREADY_EXISTS
      if (error.code === 6) throw httpError(409, `An event with the ID "${id}" already exists.`);
      throw error;
    }
    res.status(201).json({ event: { ...event, id } });
  });

  router.put("/:id", adminOnly, parseBody, async (req, res) => {
    const id = validateId(req.params.id);
    const event = { ...validateEvent(req.body), id };
    await events.doc(id).set(event);
    res.json({ event });
  });

  router.delete("/:id", adminOnly, async (req, res) => {
    await events.doc(validateId(req.params.id)).delete();
    res.status(204).end();
  });

  return router;
}

module.exports = eventsRouter;
