const { createHash } = require("crypto");
const express = require("express");
const httpError = require("./httpError");

// Firestore allows 1 MiB per document. The website shrinks pictures first.
const MAX_SIZE = "900kb";
const MAX_CACHED = 40;
const ID_PATTERN = /^[a-f0-9]{24}$/;
const PRIVATE_PICTURE = /^private\/([a-f0-9]{24})$/;

/** Looks at the content, because the declared type can be wrong. */
function detectType(data) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  throw httpError(400, "Only WebP, JPEG and PNG pictures are accepted.");
}

function validateId(id) {
  if (!ID_PATTERN.test(id)) throw httpError(404, "Picture not found.");
  return id;
}

/**
 * Pictures uploaded by administrators. Events and texts refer to them as
 * "uploads/<id>". Those of certificates, such as signatures, are kept apart as
 * "private/<id>": only administrators can open them.
 */
function picturesRouter({ db, adminOnly, isPrivate = false }) {
  const router = express.Router();
  const pictures = db.collection(isPrivate ? "privatePictures" : "pictures");
  const cache = new Map(); // id -> { type, data }, to save database reads

  router.get("/", adminOnly, async (req, res) => {
    const snapshot = await pictures.select("name", "size", "createdAt").get();
    const list = snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
    res.json({ pictures: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
  });

  const visible = isPrivate ? adminOnly : (req, res, next) => next();
  router.get("/:id", visible, async (req, res) => {
    const id = validateId(req.params.id);
    if (!cache.has(id)) {
      const snapshot = await pictures.doc(id).get();
      if (!snapshot.exists) throw httpError(404, "Picture not found.");
      const { type, data } = snapshot.data();
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
      cache.set(id, { type, data });
    }
    const { type, data } = cache.get(id);
    // The ID is made from the content, so a picture never changes.
    res.set({
      "Content-Type": type,
      "Cache-Control": isPrivate ? "no-store" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    }).send(data);
  });

  router.post("/", adminOnly, express.raw({ type: "image/*", limit: MAX_SIZE }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw httpError(400, "Send the picture as the request body.");
    const type = detectType(req.body);
    const id = createHash("sha256").update(req.body).digest("hex").slice(0, 24);
    const name = String(req.query.name ?? "").trim().slice(0, 200) || id;
    const details = { name, size: req.body.length, createdAt: new Date().toISOString() };
    await pictures.doc(id).set({ ...details, type, data: req.body });
    res.status(201).json({ picture: { ...details, id } });
  });

  router.delete("/:id", adminOnly, async (req, res) => {
    const id = validateId(req.params.id);
    const [documents, texts] = await Promise.all([
      db.collection(isPrivate ? "certificates" : "events").get(),
      db.collection("site").doc("languages").get(),
    ]);
    const used = [...documents.docs.map((doc) => doc.data()), texts.data()]
      .some((data) => JSON.stringify(data ?? {}).includes(`${isPrivate ? "private" : "uploads"}/${id}`));
    if (used) throw httpError(409, "This picture is still used on the website.");
    await pictures.doc(id).delete();
    cache.delete(id);
    res.status(204).end();
  });

  return router;
}

module.exports = { PRIVATE_PICTURE, picturesRouter };
