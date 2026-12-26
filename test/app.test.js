const {test, beforeEach, afterEach} = require("node:test");
const assert = require("node:assert/strict");
const {createCanvas} = require("@napi-rs/canvas");
const createApp = require("../src/createApp");
const httpError = require("../src/httpError");

// In-memory stand-in for the few Firestore calls the API makes.
const fakeDb = (collections) => {
  const collection = (name) => {
    const docs = collections[name] ??= new Map();
    const list = (pick = (data) => data) => ({
      get: async () => ({
        docs: [...docs].map(([id, data]) => ({id, data: () => pick(data)})),
      }),
    });
    const where = (field, operator, value) => {
      const get = async (count) => ({
        docs: (await list().get()).docs
            .filter((doc) => doc.data()[field] === value).slice(0, count),
      });
      return {get: () => get(), limit: (count) => ({get: () => get(count)})};
    };
    return {
      ...list(),
      where,
      select: (...names) => list((data) =>
        Object.fromEntries(names.map((name) => [name, data[name]]))),
      doc: (id) => ({
        id,
        get: async () =>
          ({id, exists: docs.has(id), data: () => docs.get(id)}),
        create: async (data) => {
          if (docs.has(id)) throw Object.assign(new Error("exists"), {code: 6});
          docs.set(id, data);
        },
        set: (data) => docs.set(id, data),
        update: async (data) => docs.set(id, {...docs.get(id), ...data}),
        delete: async () => docs.delete(id),
      }),
    };
  };
  const transaction = {
    get: (ref) => ref.get(),
    set: (ref, data) => ref.set(data),
  };
  const batch = () => {
    const steps = [];
    return {
      create: (ref, data) => steps.push(() => ref.create(data)),
      delete: (ref) => steps.push(() => ref.delete()),
      commit: () => Promise.all(steps.map((step) => step())),
    };
  };
  return {collection, batch, runTransaction: (run) => run(transaction)};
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
    ["DELETE", "/events/egc7"], ["PUT", "/languages"],
    ["PUT", "/events/egc7/certificate"],
    ["POST", "/events/egc7/certificate/preview"],
    ["POST", "/private-pictures"],
    ["POST", "/events/egc7/participants"],
    ["PUT", "/events/egc7/participants/0000000000"],
    ["POST", "/events/egc7/participants/delete"]];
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

const upload = (data, {token = "admin", type = "image/png",
  to = "pictures"} = {}) =>
  fetch(`${base}/${to}?name=photo.png`, {
    method: "POST",
    headers: {"Content-Type": type, "Authorization": `Bearer ${token}`},
    body: data,
  });
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  Buffer.alloc(50)]);

test("an uploaded picture can be seen by anyone and listed", async () => {
  const {picture} = await (await upload(png)).json();
  const res = await call("GET", `/pictures/${picture.id}`);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.match(res.headers.get("cache-control"), /immutable/);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);

  const list = await call("GET", "/pictures", {token: "admin"});
  assert.deepEqual((await list.json()).pictures, [picture]);
  assert.equal((await call("GET", "/pictures")).status, 401);
});

test("only administrators upload, and only real pictures", async () => {
  assert.equal((await upload(png, {token: "member"})).status, 403);
  assert.equal((await upload(Buffer.from("<svg/>"))).status, 400);
  assert.equal((await upload(png, {type: "text/html"})).status, 400);
  assert.equal((await upload(Buffer.concat([png, Buffer.alloc(1e6)]))).status,
      413);
  assert.equal((await call("GET", "/pictures/nope")).status, 404);
});

test("a picture in use cannot be deleted", async () => {
  const token = "admin";
  const {picture} = await (await upload(png)).json();
  const path = `/pictures/${picture.id}`;
  docs.set("egc9", {content: {en: {image: `uploads/${picture.id}`}}});
  assert.equal((await call("DELETE", path)).status, 401);
  assert.equal((await call("DELETE", path, {token})).status, 409);
  docs.delete("egc9");
  assert.equal((await call("GET", path)).status, 200);
  assert.equal((await call("DELETE", path, {token})).status, 204);
  assert.equal((await call("GET", path)).status, 404);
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

const design = {
  published: true, template: "strata", background: "", color: "#07171a", font: "gelasio",
  name: {x: 50, y: 45, size: 16}, code: {x: 50, y: 85, size: 22},
  logos: [],
  signatories: [{name: "A. B.", image: "", role: {en: "Chair", fr: "Président"}}],
  content: {en: {title: "Certificate"}, fr: {title: "Attestation"}},
};
const admin = (method, path, body) =>
  call(method, `/events/egc7${path}`, {token: "admin", body});
const saveDesign = (changes = {}, revision = 0) =>
  admin("PUT", "/certificate", {design: {...design, ...changes}, revision});
const addPeople = async (...participants) =>
  (await admin("POST", "/participants", {participants})).json();

test("a participant sees their certificate once it is published", async () => {
  const {participants: [ada]} =
    await addPeople({name: " Ada  Eko ", email: "ada@x.org", role: "x"});
  assert.match(ada.code, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  assert.equal((await call("GET", `/certificates/${ada.code}`)).status, 403);
  assert.equal((await saveDesign({published: false})).status, 200);
  assert.equal((await call("GET", `/certificates/${ada.code}`)).status, 403);
  await saveDesign({}, 1);

  // Typed by hand: small letters, a hyphen, and O and L for 0 and 1
  const typed = `${ada.code.slice(0, 5)}-${ada.code.slice(5)}`.toLowerCase()
      .replace(/0/g, "o").replace(/1/g, "l");
  const res = await call("GET", `/certificates/${typed}`);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const {certificate} = await res.json();
  // Nothing else: no email address, and no parts of the design.
  assert.deepEqual(certificate, {
    code: ada.code, name: "Ada Eko", languages: ["en", "fr"],
    event: {id: "egc7", title: {en: "New", fr: "Nouveau"}},
  });
});

test("wrong codes are refused, and blocked when repeated", async () => {
  assert.equal((await call("GET", "/certificates/ABCDE-12345")).status, 404);
  assert.equal((await call("GET", "/certificates/short")).status, 404);
  const tries = Array.from({length: 60},
      () => call("GET", "/certificates/0000000000"));
  const statuses = (await Promise.all(tries)).map(({status}) => status);
  assert.ok(statuses.includes(429));
});

test("a list can be sent again without duplicates", async () => {
  const people = [{name: "Ada Eko", email: "ada@x.org"}, {name: "Ben Fru"}];
  assert.equal((await addPeople(...people, people[1])).participants.length, 2);
  const again = await addPeople({name: "ADA EKO", email: "Ada@x.org"},
      {name: "Ada Eko", email: "other@x.org"});
  assert.equal(again.skipped, 1);
  const {participants} = await (await admin("GET", "/participants")).json();
  assert.equal(participants.length, 3);
  assert.equal(new Set(participants.map(({code}) => code)).size, 3);

  for (const body of [{}, {participants: [{name: " "}]},
    {participants: [{name: "A", email: "nope"}]},
    {participants: Array(401).fill({name: "A"})}]) {
    assert.equal((await admin("POST", "/participants", body)).status, 400);
  }
  const elsewhere = await call("POST", "/events/nope/participants",
      {token: "admin", body: {participants: people}});
  assert.equal(elsewhere.status, 404);
});

test("participants can be corrected and removed, per event", async () => {
  const {participants: [ada, ben]} =
    await addPeople({name: "Ada"}, {name: "Ben"});
  const path = `/participants/${ada.code}`;
  const res = await admin("PUT", path, {name: "Ada Eko", email: ""});
  assert.equal((await res.json()).participant.code, ada.code);
  docs.set("egc8", {...valid});
  const other = (method, rest, body) =>
    call(method, `/events/egc8${rest}`, {token: "admin", body});
  assert.equal((await other("PUT", path, {name: "X"})).status, 404);
  await other("POST", "/participants/delete", {codes: [ada.code]});

  // An event cannot be deleted while people have a certificate for it.
  assert.equal((await admin("DELETE", "")).status, 409);
  await admin("POST", "/participants/delete", {codes: [ada.code, "x"]});
  const {participants} = await (await admin("GET", "/participants")).json();
  assert.deepEqual(participants.map(({name}) => name), ["Ben"]);
  await admin("POST", "/participants/delete", {codes: [ben.code]});
  assert.equal((await admin("DELETE", "")).status, 204);
});

test("the design is checked, and saved only by its last reader", async () => {
  const read = async () => (await admin("GET", "/certificate")).json();
  assert.deepEqual(await read(), {design: null, revision: 0});
  assert.equal((await saveDesign({extra: 1})).status, 200);
  assert.equal((await saveDesign()).status, 409);
  const saved = await read();
  assert.equal(saved.revision, 1);
  assert.equal(saved.design.extra, undefined);
  for (const wrong of [{template: "x"}, {color: "red"}, {font: "comic"}, {content: {en: {}}},
    {logos: Array(5).fill("")}, {logos: ["egc7/a.webp"]},
    {background: `uploads/${"a".repeat(24)}`}, {code: {x: 50, y: 85, size: 3}}, {name: {x: 50, y: 101, size: 16}},
    {code: null}, {signatories: [{name: 5}]}, {template: "picture"}]) {
    assert.equal((await saveDesign(wrong, 1)).status, 400);
  }
  assert.equal((await call("GET", "/events/egc7/certificate")).status, 401);
  assert.equal((await call("GET", "/events/egc7/participants")).status, 401);
});

const photo = (color) => {
  const canvas = createCanvas(300, 200);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 300, 200);
  return canvas.toBuffer("image/png");
};
const uploadPrivate = async (color = "white") => (await (await upload(
    photo(color), {to: "private-pictures"})).json()).picture;

test("pictures of certificates are only for administrators", async () => {
  const {id} = await uploadPrivate();
  const path = `/private-pictures/${id}`;
  assert.equal((await call("GET", path)).status, 401);
  assert.equal((await call("GET", path, {token: "member"})).status, 403);
  assert.equal((await call("GET", "/private-pictures")).status, 401);
  assert.equal((await call("GET", `/pictures/${id}`)).status, 404);
  const res = await call("GET", path, {token: "admin"});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");

  await saveDesign({template: "picture", background: `private/${id}`});
  assert.equal((await call("DELETE", path, {token: "admin"})).status, 409);
});

const bytes = async (res) => Buffer.from(await res.arrayBuffer());

test("the finished certificate is a picture and a PDF", async () => {
  const {participants: [ada]} = await addPeople({name: "Ŋgum Ɛkɔ"});
  const path = `/certificates/${ada.code}`;
  assert.equal((await call("GET", `${path}/pdf`)).status, 403);
  const {id} = await uploadPrivate();
  await saveDesign({signatories: [{...design.signatories[0],
    image: `private/${id}`}]});

  const picture = await call("GET", `${path}/picture`);
  assert.equal(picture.headers.get("content-type"), "image/jpeg");
  assert.equal(picture.headers.get("cache-control"), "no-store");
  const english = await bytes(picture);
  assert.equal(english.readUInt16BE(0), 0xffd8);
  const french = await bytes(await call("GET", `${path}/picture?language=fr`));
  assert.notDeepEqual(french, english);

  const pdf = await call("GET", `${path}/pdf`);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match((await bytes(pdf)).toString("latin1"), /^%PDF-1.4[^]*%%EOF\n$/);

  // A corrected name shows at once.
  await admin("PUT", `/participants/${ada.code}`, {name: "Ada", email: ""});
  assert.notDeepEqual(await bytes(await call("GET", `${path}/picture`)),
      english);
});

test("a certificate without its picture is not given out", async () => {
  const {participants: [ada]} = await addPeople({name: "Ada"});
  await saveDesign({logos: [`private/${"a".repeat(24)}`]});
  const res = await call("GET", `/certificates/${ada.code}/picture`);
  assert.equal(res.status, 500);
});

test("a design can be seen before it is saved", async () => {
  const preview = (changes, rest) => admin("POST", "/certificate/preview",
      {design: {...design, ...changes}, name: "Ada", language: "en", ...rest});
  const res = await preview();
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  const small = await bytes(await preview({}, {small: true}));
  assert.ok(small.length < (await bytes(res)).length);
  assert.equal((await preview({color: "red"})).status, 400);
  assert.deepEqual(await (await admin("GET", "/certificate")).json(),
      {design: null, revision: 0});
});

test("names that cannot be printed are refused", async () => {
  const names = ["Ŋgùm Ɛ\u0301kɔ̀", "Éloïse Nguyễn-O’Neil", "Иван", "Ελένη"];
  const {participants} = await addPeople(...names.map((name) => ({name})));
  assert.equal(participants.length, 4);
  const res = await admin("POST", "/participants",
      {participants: [{name: "Ada"}, {name: "李雷"}]});
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /李雷/);
});

test("only the listed sites may call the API from a browser", async () => {
  const allowed = async (origin) => {
    const res = await fetch(base + "/events", {headers: {origin}});
    return res.headers.get("access-control-allow-origin");
  };
  assert.equal(await allowed("https://site.example"), "https://site.example");
  assert.equal(await allowed("https://other.example"), null);
});
