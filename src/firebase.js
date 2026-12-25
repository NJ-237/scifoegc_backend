const { applicationDefault, cert, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const { FIREBASE_PROJECT_ID, FIREBASE_SERVICE_ACCOUNT, GOOGLE_APPLICATION_CREDENTIALS } = process.env;

function stop(message) {
  console.error(`${message} See README.md.`);
  process.exit(1);
}

/** The key is a file on your computer, or its contents in a setting on Render. */
function getCredential() {
  if (FIREBASE_SERVICE_ACCOUNT) {
    try {
      return cert(JSON.parse(FIREBASE_SERVICE_ACCOUNT));
    } catch {
      // The original error could quote part of the key, so it is not logged.
      stop("FIREBASE_SERVICE_ACCOUNT is not a valid key. Paste the whole JSON file.");
    }
  }
  if (GOOGLE_APPLICATION_CREDENTIALS) return applicationDefault();
  return stop("Set GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT.");
}

initializeApp({ credential: getCredential(), projectId: FIREBASE_PROJECT_ID });

module.exports = { db: getFirestore(), auth: getAuth() };
