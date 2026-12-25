const httpError = require("./httpError");

const SESSION_MS = 8 * 60 * 60 * 1000;
const SIGN_IN_URL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword";
const WRONG_LOGIN = ["INVALID_LOGIN_CREDENTIALS", "EMAIL_NOT_FOUND", "INVALID_PASSWORD", "INVALID_EMAIL", "USER_DISABLED"];

/** Checks an email and password with Firebase; resolves to an ID token. */
function createPasswordCheck(apiKey) {
  return async (email, password) => {
    const response = await fetch(`${SIGN_IN_URL}?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json();
    if (response.ok) return body.idToken;

    // Messages look like "CODE" or "CODE : explanation".
    const code = (body.error?.message || "").split(" ")[0];
    if (WRONG_LOGIN.includes(code)) throw httpError(401, "Incorrect email or password.");
    if (code === "TOO_MANY_ATTEMPTS_TRY_LATER") throw httpError(429, "Too many attempts. Please try again later.");
    throw new Error(`Firebase sign-in failed: ${body.error?.message}`);
  };
}

/** Signs an administrator in; resolves to a session token for the website. */
async function login({ auth, checkPassword }, { email, password } = {}) {
  if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
    throw httpError(400, "Email and password are required.");
  }
  const idToken = await checkPassword(email, password);
  const claims = await auth.verifyIdToken(idToken);
  if (claims.admin !== true) throw httpError(403, "This account is not an administrator.");

  const token = await auth.createSessionCookie(idToken, { expiresIn: SESSION_MS });
  return { token, expiresAt: Date.now() + SESSION_MS };
}

/** Express middleware that lets only signed-in administrators through. */
function requireAdmin(auth) {
  return async (req, res, next) => {
    const token = (req.get("authorization") || "").match(/^Bearer (.+)$/)?.[1];
    if (!token) throw httpError(401, "Please sign in.");

    let claims;
    try {
      // "true" also refuses sessions that were revoked.
      claims = await auth.verifySessionCookie(token, true);
    } catch {
      throw httpError(401, "Your session has expired. Please sign in again.");
    }
    if (claims.admin !== true) throw httpError(403, "This account is not an administrator.");
    next();
  };
}

module.exports = { createPasswordCheck, login, requireAdmin };
