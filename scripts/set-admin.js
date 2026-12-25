/**
 * Gives an existing Firebase Authentication user admin rights, or removes them.
 *   npm run set-admin -- someone@example.org
 *   npm run set-admin -- someone@example.org --remove
 */
const { auth } = require("../src/firebase");

async function main() {
  const args = process.argv.slice(2);
  const email = args.find((arg) => !arg.startsWith("--"));
  const remove = args.includes("--remove");
  if (!email) throw new Error("Usage: npm run set-admin -- <email> [--remove]");

  const user = await auth.getUserByEmail(email);
  await auth.setCustomUserClaims(user.uid, { ...user.customClaims, admin: !remove });
  // Ends sessions that still carry the old rights.
  await auth.revokeRefreshTokens(user.uid);
  console.log(`${email} is ${remove ? "no longer" : "now"} an administrator.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
