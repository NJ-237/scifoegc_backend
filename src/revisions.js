const httpError = require("./httpError");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Replaces a document, but only if nobody saved it since the client read it.
 * A document without a revision (or that does not exist yet) counts as 0.
 */
function saveRevision(db, ref, revision, data) {
  if (!Number.isInteger(revision) || revision < 0) {
    throw httpError(400, "The revision must be the number received when reading.");
  }
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.data()?.revision ?? 0;
    if (current !== revision) {
      throw httpError(409, "Someone else saved changes in the meantime.");
    }
    const saved = { ...data, revision: current + 1, updatedAt: new Date().toISOString() };
    transaction.set(ref, saved);
    return saved;
  });
}

module.exports = { isObject, saveRevision };
