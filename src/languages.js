const express = require("express");
const httpError = require("./httpError");
const { isObject, saveRevision } = require("./revisions");

/**
 * The texts that administrators changed. The website combines them with its
 * own en.json and fr.json, so only the differences are stored here.
 */
function languagesRouter({ db, adminOnly }) {
  const router = express.Router();
  const ref = db.collection("site").doc("languages");
  const toResponse = (data) => ({
    languages: { en: data?.en ?? {}, fr: data?.fr ?? {} },
    revision: data?.revision ?? 0,
  });

  router.get("/", async (req, res) => {
    res.json(toResponse((await ref.get()).data()));
  });

  router.put("/", adminOnly, express.json({ limit: "900kb" }), async (req, res) => {
    const { languages, revision } = req.body ?? {};
    if (!isObject(languages?.en) || !isObject(languages?.fr)) {
      throw httpError(400, "The texts need an English (en) and a French (fr) part.");
    }
    const { en, fr } = languages;
    res.json(toResponse(await saveRevision(db, ref, revision, { en, fr })));
  });

  return router;
}

module.exports = languagesRouter;
