const { createPasswordCheck } = require("./src/auth");
const createApp = require("./src/createApp");
const { db, auth } = require("./src/firebase");

const { PORT = 3000, ALLOWED_ORIGINS = "", FIREBASE_WEB_API_KEY, TRUST_PROXY = 0 } = process.env;

const app = createApp({
  db,
  auth,
  checkPassword: createPasswordCheck(FIREBASE_WEB_API_KEY),
  allowedOrigins: ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
  trustProxy: Number(TRUST_PROXY),
});

app.listen(PORT, (error) => {
  if (error) throw error;
  console.log(`Server running on port ${PORT}`);
});
