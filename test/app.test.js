const {test, beforeEach, afterEach} = require("node:test");
const assert = require("node:assert/strict");
const createApp = require("../src/createApp");
const httpError = require("../src/httpError");

// In-memory stand-in for the few Firestore calls the API makes.
const fakeDb = (collections) => {
  const collection = (name) => {
    const docs = collections[name] ??= new Map();
    return {
      get: async () => ({
        docs: [...docs].map(([id, data]) => ({id, data: () => data})),
      }),
      doc: (id) => ({
        id,
        get: async () =>
          ({id, exists: docs.has(id), data: () => docs.get(id)}),
        create: async (data) => {
          if (docs.has(id)) throw Object.assign(new Error("exists"), {code: 6});
          docs.set(id, data);
        },
        set: (data) => docs.set(id, data),
        delete: async () => docs.delete(id),
      }),
    };
  };
  const transaction = {
    get: (ref) => ref.get(),
    set: (ref, data) => ref.set(data),
  };
  return {collection, runTransaction: (run) => run(transaction)};
};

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

const valid = {
  startDate: "2027-01-01",
  endDate: "2027-01-03",
  content: {en: {title: "New"}, fr: {title: "Nouveau"}},
};
const titled = (title) =>
  ({...valid, content: {en: {title}, fr: {title}}});

let docs;
let server;
let base;

beforeEach(async () => {
  docs = new Map([["egc7", {...valid, revision: 3}]]);
  const logger = {warn() {}, error() {}};
  server = createApp({
    db: fakeDb({events: docs}), auth, checkPassword, logger,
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

test("anyone can read events", async () => {
  const list = await call("GET", "/events");
  assert.equal(list.status, 200);
  assert.equal((await list.json()).events[0].id, "egc7");
  assert.equal((await call("GET", "/events/egc7")).status, 200);
  assert.equal((await call("GET", "/events/nope")).status, 404);
});

test("writes are refused without an admin account", async () => {
  const attempts = [["POST", "/events"], ["PUT", "/events/egc7"],
    ["DELETE", "/events/egc7"], ["PUT", "/languages"]];
  for (const [method, path] of attempts) {
    const body = method === "DELETE" ? undefined : valid;
    assert.equal((await call(method, path, {body})).status, 401);
    assert.equal(
        (await call(method, path, {body, token: "forged"})).status, 401);
    assert.equal(
        (await call(method, path, {body, token: "member"})).status, 403);
  }
  assert.equal(docs.size, 1);
  assert.equal(docs.get("egc7").revision, 3);
});

test("an admin can create, update and delete", async () => {
  const token = "admin";
  const created = await call("POST", "/events",
      {token, body: {...valid, id: "egc8", extra: "x"}});
  assert.equal(created.status, 201);
  assert.deepEqual(Object.keys(docs.get("egc8")).sort(),
      ["content", "endDate", "revision", "startDate", "updatedAt"]);

  // The ID in the address wins over the one in the body.
  const updated = await call("PUT", "/events/egc8",
      {token, body: {...titled("Edited"), id: "other", revision: 1}});
  assert.equal((await updated.json()).event.revision, 2);
  assert.equal(docs.get("egc8").content.en.title, "Edited");
  assert.equal(docs.has("other"), false);

  assert.equal((await call("DELETE", "/events/egc8", {token})).status, 204);
  assert.equal(docs.has("egc8"), false);
});

test("nobody overwrites a change they have not seen", async () => {
  const save = (path, body) => call("PUT", path, {token: "admin", body});
  assert.equal(
      (await save("/events/egc7", {...titled("A"), revision: 3})).status, 200);
  assert.equal(
      (await save("/events/egc7", {...titled("B"), revision: 3})).status, 409);
  assert.equal((await save("/events/egc7", titled("C"))).status, 400);
  assert.equal(docs.get("egc7").content.en.title, "A");

  // An event deleted meanwhile does not come back
  docs.delete("egc7");
  assert.equal(
      (await save("/events/egc7", {...titled("D"), revision: 4})).status, 409);

  // Documents saved before revisions existed count as 0
  docs.set("old", {title: "Old"});
  assert.equal(
      (await save("/events/old", {...titled("E"), revision: 0})).status, 200);

  const languages = {en: {a: "1"}, fr: {a: "2"}};
  assert.equal((await save("/languages", {languages, revision: 0})).status, 200);
  assert.equal((await save("/languages", {languages, revision: 0})).status, 409);
});

test("anyone can read the texts, and an admin can change them", async () => {
  const read = async () => (await call("GET", "/languages")).json();
  assert.deepEqual(await read(), {languages: {en: {}, fr: {}}, revision: 0});
  const languages = {en: {home: {title: "Hi"}}, fr: {}};
  await call("PUT", "/languages",
      {token: "admin", body: {languages, revision: 0}});
  assert.deepEqual(await read(), {languages, revision: 1});
  for (const body of [{}, {languages: {en: {}}, revision: 1},
    {languages: {en: [], fr: {}}, revision: 1}]) {
    const res = await call("PUT", "/languages", {token: "admin", body});
    assert.equal(res.status, 400);
  }
});

test("creating never overwrites an existing event", async () => {
  const res = await call("POST", "/events",
      {token: "admin", body: {...valid, id: "egc7"}});
  assert.equal(res.status, 409);
  assert.equal(docs.get("egc7").revision, 3);
});

test("dates may be undecided, and one-day events need one date", async () => {
  const create = async (id, startDate, endDate) => (await (await call(
      "POST", "/events",
      {token: "admin", body: {...valid, id, startDate, endDate}},
  )).json()).event;
  assert.equal((await create("later", "", "")).startDate, "");
  assert.equal((await create("short", "2027-02-01", "")).endDate, "2027-02-01");
});

test("invalid input gets a 400 with a message", async () => {
  for (const body of ["{broken", [], {}, valid, {...valid, id: "a/b"},
    {...valid, id: "x", content: {en: {title: "Only English"}}},
    {...valid, id: "x", content: {en: {title: "A"}, fr: {title: " "}}},
    {...valid, id: "x", startDate: "November 18"},
    {...valid, id: "x", startDate: "2027-02-31"},
    {...valid, id: "x", startDate: ""},
    {...valid, id: "x", endDate: "2026-12-31"}]) {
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
