const {test, beforeEach, afterEach} = require("node:test");
const assert = require("node:assert/strict");
const createApp = require("../src/createApp");
const httpError = require("../src/httpError");

// In-memory stand-in for the few Firestore calls the API makes.
const fakeDb = (docs) => ({
  collection: () => ({
    get: async () => ({
      docs: [...docs].map(([id, data]) => ({id, data: () => data})),
    }),
    doc: (id = "generated") => ({
      id,
      get: async () =>
        ({id, exists: docs.has(id), data: () => docs.get(id)}),
      create: async (data) => {
        if (docs.has(id)) throw Object.assign(new Error("exists"), {code: 6});
        docs.set(id, data);
      },
      set: async (data) => docs.set(id, data),
      delete: async () => docs.delete(id),
    }),
  }),
});

const verify = async (token) => {
  if (token === "admin") return {admin: true};
  if (token === "member") return {};
  throw new Error("invalid token");
};
const auth = {
  verifyIdToken: verify,
  verifySessionCookie: verify,
  createSessionCookie: async (token) => token,
};
// The fake accounts use their name as password.
const checkPassword = async (email, password) => {
  if (email === "broken") throw new Error("secret detail");
  if (email !== password) throw httpError(401, "Incorrect email or password.");
  return email;
};

let docs;
let server;
let base;

beforeEach(async () => {
  docs = new Map([["egc7", {id: "egc7", title: "EGC7", date: "2026-11-18"}]]);
  const logger = {warn() {}, error() {}};
  server = createApp({
    db: fakeDb(docs), auth, checkPassword, logger,
    allowedOrigins: ["https://site.example"],
  }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});

afterEach(() => new Promise((resolve) => server.close(resolve)));

const call = (method, path, {token, body} = {}) => fetch(base + path, {
  method,
  headers: {
    "Content-Type": "application/json",
    "Connection": "close",
    ...(token ? {Authorization: `Bearer ${token}`} : {}),
  },
  body: body === undefined ? undefined :
    typeof body === "string" ? body : JSON.stringify(body),
});

const valid = {title: "New", date: "2027-01-01"};

test("anyone can read events", async () => {
  const list = await call("GET", "/events");
  assert.equal(list.status, 200);
  assert.equal((await list.json()).events[0].id, "egc7");
  assert.equal((await call("GET", "/events/egc7")).status, 200);
  assert.equal((await call("GET", "/events/nope")).status, 404);
});

test("writes are refused without an admin account", async () => {
  const attempts = [["POST", "/events"], ["PUT", "/events/egc7"],
    ["DELETE", "/events/egc7"]];
  for (const [method, path] of attempts) {
    const body = method === "DELETE" ? undefined : valid;
    assert.equal((await call(method, path, {body})).status, 401);
    assert.equal(
        (await call(method, path, {body, token: "forged"})).status, 401);
    assert.equal(
        (await call(method, path, {body, token: "member"})).status, 403);
  }
  assert.equal(docs.size, 1);
  assert.equal(docs.get("egc7").title, "EGC7");
});

test("an admin can create, update and delete", async () => {
  const token = "admin";
  const created = await call("POST", "/events",
      {token, body: {...valid, id: "egc8", _id: "x"}});
  assert.equal(created.status, 201);
  assert.deepEqual(docs.get("egc8"), {...valid, id: "egc8"});

  // The ID in the address wins over the one in the body.
  await call("PUT", "/events/egc8",
      {token, body: {...valid, title: "Edited", id: "other"}});
  assert.equal(docs.get("egc8").title, "Edited");
  assert.equal(docs.has("other"), false);

  assert.equal((await call("DELETE", "/events/egc8", {token})).status, 204);
  assert.equal(docs.has("egc8"), false);
});

test("an ID is generated when none is given", async () => {
  const res = await call("POST", "/events",
      {token: "admin", body: {...valid, id: ""}});
  assert.equal((await res.json()).event.id, "generated");
});

test("creating never overwrites an existing event", async () => {
  const res = await call("POST", "/events",
      {token: "admin", body: {...valid, id: "egc7"}});
  assert.equal(res.status, 409);
  assert.equal(docs.get("egc7").title, "EGC7");
});

test("invalid input gets a 400 with a message", async () => {
  for (const body of ["{broken", [], {}, {title: "No date"},
    {...valid, id: "a/b"}]) {
    const res = await call("POST", "/events", {token: "admin", body});
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  }
});

test("server errors do not leak details", async () => {
  docs[Symbol.iterator] = () => {
    throw new Error("secret detail");
  };
  const res = await call("GET", "/events");
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /secret/);
});

const login = (email, password) =>
  call("POST", "/auth/login", {body: {email, password}});

test("only administrators can sign in, and their token works", async () => {
  assert.equal((await login("admin", "wrong")).status, 401);
  assert.equal((await login("member", "member")).status, 403);
  assert.equal((await login("admin")).status, 400);
  assert.equal((await login({}, {})).status, 400);
  assert.equal((await login("broken", "x")).status, 500);

  const session = await (await login("admin", "admin")).json();
  assert.ok(session.expiresAt > Date.now());
  const res = await call("DELETE", "/events/egc7", {token: session.token});
  assert.equal(res.status, 204);
});

test("repeated wrong passwords are blocked", async () => {
  for (let i = 0; i < 10; i++) await login("admin", "wrong");
  const res = await login("admin", "admin");
  assert.equal(res.status, 429);
  assert.ok((await res.json()).error);
  // Same account, written differently
  assert.equal((await login(" ADMIN", "wrong")).status, 429);
  // Other accounts are not affected
  assert.equal((await login("member", "wrong")).status, 401);
});

test("only the listed sites may call the API from a browser", async () => {
  const allowed = async (origin) => {
    const res = await fetch(base + "/events", {headers: {origin}});
    return res.headers.get("access-control-allow-origin");
  };
  assert.equal(await allowed("https://site.example"), "https://site.example");
  assert.equal(await allowed("https://other.example"), null);
});
