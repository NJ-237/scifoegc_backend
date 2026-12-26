# SciFo-EGC backend

Node + Express API for the SciFo-EGC website (`scifo-egc`). It is the only
program that talks to Firebase: the website calls the API for events, for changed
texts and for administrator sign-in.

```
Vue app ──HTTP /api──▶ this server ──Admin SDK──▶ Firestore and Firebase Auth
```

## Run locally

Needs Node 22.9 or newer.

1. Download a key from Firebase console > Project settings > Service accounts.
   Keep it outside this folder: it gives full access to the project.
2. Copy `.env.example` to `.env` and fill it in.
3. `npm install`, then `npm run dev`. The API runs on http://localhost:3000.

**The local server uses the live database.** `npm test` does not: it uses a fake one.

## First-time setup

1. In the Firebase console, enable Authentication > Email/Password and add a
   user for each administrator.
2. `npm run set-admin -- someone@example.org`
3. `npm run seed -- --overwrite` copies the website's events, with their French
   text, to Firestore. It saves a backup in `backups/` first. Use `--overwrite`
   only this once: later it would undo edits made on the admin page.

## Database

| Document | Fields |
|---|---|
| `events/<id>` | `startDate`, `endDate` (`2026-11-18`, or empty), `content.en`, `content.fr`, `revision`, `updatedAt` |
| `site/languages` | `en`, `fr`: only the texts that administrators changed; `revision`, `updatedAt` |
| `certificates/<event id>` | The design of the event's certificate: `published`, `template`, `background`, `color`, `name`, `code`, `logos`, `signatories`, `content.en`, `content.fr`, `revision`, `updatedAt` |
| `participants/<code>` | `name`, `email` (may be empty), `eventId`, `createdAt`. The document ID is the participant's code |
| `pictures/<id>` | `name`, `size`, `type`, `data`, `createdAt`: pictures uploaded in the admin portal |
| `privatePictures/<id>` | The same, for certificates: empty designs, signatures and logos. Designs refer to them as `private/<id>` |

Each save must name the `revision` it started from. If someone else saved in the
meantime, the API answers 409 instead of overwriting their work.

Pictures are in Firestore because Firebase Storage needs a paid plan. The website
shrinks them before uploading, usually to less than 300 kB; the free plan holds 1 GB.

### Certificates

The server draws every certificate itself and sends only the finished page, so the
empty design and the signatures cannot be downloaded. Each one has a QR code that
opens `https://scifoegc.org/certificates` with its code; that page shows the name on
record, which exposes a forged certificate. A visible signature can still be copied
from a finished certificate.

`src/certificateDrawing.js` draws the templates. To add one, add it to `DESIGNS`, to
`TEMPLATES` in `src/certificates.js`, and to the website. Keep the pictures small:
the free server has 512 MB of memory. The fonts in `assets/fonts` are under the SIL
Open Font License; `PRINTABLE` in `src/certificates.js` lists the characters they have.

### Older events

Events used to have English fields at the top and French under `translations.fr`.
The website still understands that. To convert them:

```sh
npm run migrate             # shows what would change
npm run migrate -- --apply  # saves a backup in backups/, then converts
```

## Deploy on Render

`render.yaml` holds the settings for Render's free plan.

1. Push this project to GitHub.
2. In the Render dashboard, choose New > Blueprint and select the repository.
3. Render asks for two values:
   - `FIREBASE_SERVICE_ACCOUNT`: the whole contents of the service account key file
   - `FIREBASE_WEB_API_KEY`: from Firebase console > Project settings > General
4. When the deploy is finished, open `https://<name>.onrender.com/api/health`. It
   should show `{"ok":true}`. The name is in the dashboard.
5. Build the website with `VITE_API_BASE_URL=https://<name>.onrender.com/api`.

After that, every push to the default branch runs the tests and deploys. To let
another site use the API, add its address to `ALLOWED_ORIGINS` in `render.yaml`.

The free server sleeps after 15 minutes without visitors and takes about a
minute to wake up. Meanwhile the website shows its saved copy of the events. The
free plan has no shell, so run `set-admin` and `seed` on your own computer.

## API

| Request | Access | Purpose |
|---|---|---|
| `GET /api/health` | public | Check that the server runs |
| `GET /api/events`, `GET /api/events/:id` | public | Read events |
| `POST /api/auth/login` | public, limited | `{email, password}` → `{token, expiresAt}`, valid for 8 hours |
| `POST /api/events` | admin | Create; 409 if the ID exists |
| `PUT /api/events/:id` | admin | Replace; 409 if changed since it was read |
| `DELETE /api/events/:id` | admin | Delete; 409 while the event has participants |
| `GET /api/certificates/:code` | public, limited | Name, event and languages for one code; 403 until the certificates are published |
| `GET /api/certificates/:code/picture`, `/pdf` | public, limited | The finished certificate; `?language=en` or `fr` |
| `GET`, `PUT /api/events/:id/certificate` | admin | Read or replace the design; 409 if changed since it was read |
| `POST /api/events/:id/certificate/preview` | admin | Picture of the unsaved `{design, name, language, small}` |
| `GET /api/events/:id/participants` | admin | List the participants with their codes |
| `POST /api/events/:id/participants` | admin | Add at most 400; people already on the list are skipped |
| `PUT /api/events/:id/participants/:code` | admin | Correct a name or email address |
| `POST /api/events/:id/participants/delete` | admin | Remove those in `{codes}` |
| `GET /api/languages` | public | Read the changed texts |
| `PUT /api/languages` | admin | Replace them; 409 if changed since they were read |
| `GET /api/pictures/:id` | public | Show an uploaded picture |
| `GET /api/pictures` | admin | List them |
| `POST /api/pictures?name=` | admin | Upload a WebP, JPEG or PNG file of at most 900 kB |
| `DELETE /api/pictures/:id` | admin | Delete; 409 while an event or text uses it |
| `/api/private-pictures` | admin | The same four requests for the pictures of certificates; reading needs an admin too |

Admin requests send `Authorization: Bearer <token>`. Errors look like
`{"error": "message"}`.
