# driving-theory-backend

## Source structure

The Firebase entry point is kept small in `functions/index.js`. Application
code is organized by feature:

- `functions/src/features/categories/` - category endpoints
- `functions/src/features/exams/` - exam management endpoints
- `functions/src/features/questions/` - question and answer-key endpoints
- `functions/src/features/sessions/` - exam sessions, answers, scoring, expiry
- `functions/src/features/candidates/` - candidate authentication
- `functions/src/config/` - shared Firebase initialization
- `functions/src/shared/` - shared reusable logic

## Candidate authentication

The `registerCandidate` endpoint creates an Authentication account and a
`candidates/{uid}` profile containing only `uid`, `name`, `email`, `createdAt`,
and `role`. Login uses Firebase Identity Toolkit and returns an ID token and
refresh token. Send the ID token as `Authorization: Bearer <ID_TOKEN>` to
`getCurrentCandidate`, `startExam`, `submitAnswer`, and `finishExam`. Candidate
identity for exam sessions always comes from the verified token.

Set `FIREBASE_WEB_API_KEY` in the Functions environment to the Firebase Web API
key for the project. Do not commit a production key in source control. Local
emulator sign-in accepts a placeholder API key; the Firebase CLI exposes the
Auth emulator to Functions through `FIREBASE_AUTH_EMULATOR_HOST`.

## Bruno examples

Use `baseUrl` as `http://127.0.0.1:5001/drivingtheoryapp-7f14d/us-central1`
for emulators. Replace it with the deployed Functions base URL in production.
Set `token` from the login response and set `examId` from the existing exams
endpoint. `sessionId` comes from the start exam response.

Register candidate (`POST {{baseUrl}}/registerCandidate`):

```json
{
  "name": "Candidate Name",
  "email": "candidate@example.com",
  "password": "StrongPassword123"
}
```

Login candidate (`POST {{baseUrl}}/loginCandidate`):

```json
{
  "email": "candidate@example.com",
  "password": "StrongPassword123"
}
```

Save `idToken` as `token`. Get current candidate (`GET
{{baseUrl}}/getCurrentCandidate`), with header:

```text
Authorization: Bearer {{token}}
```

Start exam (`POST {{baseUrl}}/startExam`), with the same Authorization header:

```json
{"examId": "{{examId}}"}
```

Submit answer (`POST {{baseUrl}}/submitAnswer`), with the same Authorization
header:

```json
{"sessionId": "{{sessionId}}", "questionId": "{{questionId}}", "answer": true}
```

Finish exam (`POST {{baseUrl}}/finishExam`), with the same Authorization
header:

```json
{"sessionId": "{{sessionId}}"}
```

Leave exam (`POST {{baseUrl}}/leaveExam`), with the same candidate
Authorization header:

```json
{"sessionId": "{{sessionId}}"}
```

On success, the endpoint returns HTTP 200 with status `abandoned`, score `0`,
and termination reason `candidate_left`. It requires a valid Firebase ID token
and derives the candidate UID from that token. Expected errors include 400 for
a missing session ID, 401 for a missing or invalid token, 403 for another
candidate's session, 404 for an unknown session, and 409 if the session is no
longer active, its deadline has passed, or its attempt record is missing or
inconsistent. A repeated leave request returns 409 and does not alter the
existing terminal state.

Session transitions are `active` to `completed` when finished normally,
`active` to `expired` through the existing deadline handler, or `active` to
`abandoned` through this explicit endpoint. Abandonment updates the session and
attempt atomically with score zero and `terminationReason: "candidate_left"`.
The monitoring detail response includes the terminal status, score,
termination reason, and timestamp. Closing the browser or losing connectivity
does not abandon an exam; inactivity-based abandonment is not implemented.

## Emulator flow

Run `npm run emulators` from `functions/`. It starts Functions on port 5001,
Firestore on 8081, and Authentication on 9099. Use the `baseUrl` above and
register/login through the Functions endpoints. The Functions emulator routes
Admin Auth operations to the Auth emulator; login calls its Identity Toolkit
emulator endpoint when `FIREBASE_AUTH_EMULATOR_HOST` is set. Candidate profile
documents are written to the Firestore emulator. Use a local `.env` file or
your shell environment for `FIREBASE_WEB_API_KEY`; `demo-key` is sufficient
for emulator requests.

## Examiner monitoring

Examiner identity is provisioned only by a trusted operator. After verifying
the staff member out of band, an operator sets the Firebase Auth custom claim
from the local Admin SDK script. Custom claims are the authorization source;
the profile role is informational and kept in sync for the existing profile
model. The script uses Application Default Credentials and requires an
explicit Firebase project ID. Authenticate with an appropriately restricted
operator account (for example, `gcloud auth application-default login`), then
from `functions/`:

```js
node scripts/manage-role.js set <uid> examiner
node scripts/manage-role.js revoke <uid>
```

For initial Admin bootstrap, first create the user through a trusted Firebase
Authentication process and obtain its UID, then run:

```sh
node scripts/manage-role.js set <uid> admin
```

This same trusted script can provision additional Admins. No candidate-facing
endpoint accepts roles or changes claims. Revoke Examiner permission with the
`revoke` command; it clears the token role and returns the profile role to
`candidate`. Affected users must sign in again or refresh their ID token. The
backend middleware and Firestore rules enforce the verified `examiner` or
`admin` role claim.

Exam sessions now include `answeredCount`, `totalQuestions`, and
`lastActivityAt` from creation. Answer writes update the count transactionally
only for the first answer to a question, update activity time, and set
`currentQuestion` from the question order. The candidate can optionally send a
positive integer `currentQuestion` when submitting an answer to report the
current UI position. Completion records `completedAt`; automatic expiry sets
status to `expired` and also records `completedAt`. Candidate completion keeps
the existing `finishedAt` field and scoring behavior.

New HTTPS endpoints (use `Authorization: Bearer {{examinerToken}}`):

- `GET {{baseUrl}}/getExamMonitoringSessions?pageSize=50&cursor=<sessionId>`
- `GET {{baseUrl}}/getExamMonitoringSessions?examId=<examId>`
- `GET {{baseUrl}}/getExamMonitoringSession?sessionId=<sessionId>`

The list endpoint returns active sessions only, with candidate UID and name,
exam ID and title, progress fields, timestamps, and remaining seconds. It does
not return answers, scores, or answer keys. Pagination is limited to 100 rows.

There is no frontend in this repository. For automatic dashboard refreshes,
the Firebase Client SDK should attach `onSnapshot` to
`collection(db, "examSessions")` with `where("status", "==", "active")` and
`orderBy("deadline")`, using the signed-in Examiner's ID token. Add
`where("examId", "==", examId)` for one exam. Fetch candidate display names
from `candidates/{candidateId}` (allowed to examiners); session rules grant
examiners read access but never answer subcollections. Observe session changes
to receive answer counts and new sessions, and removals/status changes when a
session finishes or expires. `remainingSeconds` should be calculated locally
from `deadline` between snapshots.

The queries need composite indexes for `status + deadline` and `status + examId
+ deadline`; these are defined in `firestore.indexes.json`. New direct Firestore
reads remain protected by the role claim and the existing candidate ownership
checks. Firestore writes remain server-only.

## Examiner completion notifications

Notifications are stored at
`examinerNotifications/{examinerId}/notifications/{notificationId}`. Only the
examiner assigned by `exams/{examId}.examinerId` receives the event. Legacy
exams without an assignment still complete, expire, or become abandoned as
before; notification creation is skipped and logged until an authorized
Examiner or Admin assigns one.

Notifications are written in the same Firestore transaction as the successful
session and attempt transition. IDs are deterministic per session and event:
`{sessionId}_exam_completed`, `{sessionId}_exam_expired`, and
`{sessionId}_exam_abandoned`. This makes retries safe and prevents duplicate
notifications during concurrent transitions. The events are emitted only for
successful state changes. Candidate names are included only when available.

Endpoints require an Examiner/Admin Bearer ID token:

- `GET {{baseUrl}}/getExaminerNotifications?pageSize=50&isRead=false&cursor=<notificationId>`
- `PATCH {{baseUrl}}/markNotificationAsRead` with `{"notificationId":"..."}`

The GET response is `{ "success": true, "notifications": [...],
"nextCursor": "..." }`. The PATCH response is `{ "success": true,
"notificationId": "...", "isRead": true }`; a notification outside the
caller-owned path returns 404. Invalid read filters return 400.

An Examiner is always scoped to their own UID. An Admin may optionally pass
`examinerId` to the GET endpoint to review that examiner's notifications.
Mark-read operates only within the caller's own notification path. The list
supports `isRead=true|false`, newest-first ordering, and page sizes up to 100.

The Flutter real-time listener uses the signed-in Examiner UID:

```dart
FirebaseFirestore.instance
    .collection('examinerNotifications')
    .doc(examinerUid)
    .collection('notifications')
    .orderBy('createdAt', descending: true)
    .snapshots();
```

Each document includes `notificationId`, `examinerId`, `candidateId`, optional
`candidateName`, `examId`, `sessionId`, `type`, `title`, `message`, `isRead`,
`createdAt`, and `readAt`. Completion and expiry notifications also include
`finalScore`, `totalQuestions`, and `timeTakenSeconds` when available. Use
`PATCH /markNotificationAsRead` to update read state; client Firestore writes
are denied. Firestore rules allow an Examiner to read only their own
notifications and allow Admin reads under the existing Admin claim model.
Candidates cannot read notifications, and all direct client writes are denied.

## Exam duration tracking

`timeTakenSeconds` is an integer duration calculated by the backend from the
session's trusted `startedAt` and the terminal `completedAt` timestamp. It is
stored on both `examSessions` and the matching `examAttempts` document for
completed, expired, and abandoned sessions. The completion and abandonment
responses include it; Examiner monitoring session details include it as well.
All three notification types include it when the timestamps are valid.

Elapsed seconds are floored, never accepted from request bodies, and capped by
both the session deadline minus its start and the configured exam duration.
For auto-expiration, the cap prevents scheduler delay from inflating duration
beyond the allowed exam time. All values are written in the same transaction
as the terminal state change, so concurrent finish, leave, and expiry
operations cannot overwrite the winning duration. Invalid or missing
timestamps produce `null` instead of a fabricated value. Legacy terminal
sessions without duration remain readable and return `null` from Examiner
session detail; historical duration is not inferred. Flutter can display the
returned seconds as minutes and seconds without using a client timer as the
result source.

The unread-filter endpoint query uses the composite
`isRead + createdAt descending` index in `firestore.indexes.json`. Run unit
checks with `npm test` from `functions/`. For isolated end-to-end checks, use
the demo-only `firebase.test.json` config and start the suite from the project
root:

```powershell
$env:XDG_CONFIG_HOME = Join-Path $env:TEMP 'codex-firebase-cli-config'
firebase emulators:start --config firebase.test.json `
  --only auth,firestore,functions `
  --project demo-driving-theory-notifications
```

In another terminal run `npm run test:emulator` from `functions/`. It seeds
only the emulators, invokes the scheduled expiry handler directly for a
deterministic test, exercises the endpoints and Firestore REST Security Rules,
and attaches Firestore `onSnapshot` listeners for creation and read updates.
It does not contact production Firebase. Never use production credentials for
this local flow.

## Examiner assignment for exams

Each newly created exam must include an `examinerId` containing the assigned
user's Firebase Authentication UID. `POST /createExam` and `PATCH /updateExam`
require a Bearer ID token whose verified custom claim is `examiner` or `admin`.
The backend also loads the target UID from Firebase Authentication and accepts
it only when its trusted custom claim is `examiner` or `admin`; role values in
the request or Firestore profile are ignored. Candidates cannot create exams
or assign/change the responsible Examiner. On update, omitting `examinerId`
leaves the current assignment untouched.

`GET /getExams` returns `examinerId` for assigned exams. Existing exam
documents without the field are left unchanged, remain retrievable, and can be
updated without changing unrelated exam data. There is no automatic migration
or backfill: an authorized Examiner or Admin must assign each legacy exam via
`PATCH /updateExam` after deciding the responsible person.

Run the assignment validation unit tests with `npm test` from `functions/`.
