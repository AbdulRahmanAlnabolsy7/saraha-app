# Saraha App · Feedback Inbox

A local portfolio app for anonymous feedback. A visitor opens the demo profile link and leaves a note without signing in. The recipient uses a private inbox with search, a review queue, and a reversible archive.

![Saraha’s lavender send screen for ABDULRAHMAN](docs/send-screen.png)

## Run locally

Requires Node.js **22.13+** (tested on 24). No package installation or external service is needed.

```sh
npm start
npm test
```

1. Open the profile URL printed in the terminal. The send screen shows **ABDULRAHMAN**. Send fictional feedback only.
2. Open the inbox URL printed in the terminal and use the generated demo password.
3. Search for the note, flag it, switch to **For review**, then archive it. Archived notes can be restored or permanently deleted after confirmation.
4. Pause reception; reload the profile to see that it no longer accepts notes. Restart the server: the inbox and pause setting persist, while the owner must sign in again.

On Windows, you can also double-click **Start-Saraha.cmd** after installing Node.js.
Use `PORT` to select an alternate port. You may set `SARAHA_DEMO_PASSWORD` to a disposable password of at least 12 characters. Do not reuse a real password.

## Data and privacy

- The HTTP server listens only on loopback. The stable route slug is unchanged so existing local links still work. The **public link** is the visitor-facing route, not an internet deployment. Link copying is useful for testing in another local window; it does not make the app reachable from another device.
- A local SQLite database under `.data/` stores note text, timestamps, review/archive flags, and the reception toggle. SQLite enforces the inbox limit and pause check at insertion. Fresh databases get one fictional sample; empty existing inboxes stay empty after restart.
- Sender identity, contact details, and IP addresses are not stored with notes. The server uses the connection IP in temporary, in-memory rate-limit buckets. This is not network-level anonymity. Messages are displayed as text. Sessions are HTTP-only, short-lived and in memory.
- No messages leave the app. Flags are for the owner only, with no AI scoring or external moderation. Use fictional data only. This one-account demo is not safe for public deployment; production would need HTTPS, separate account management, an abuse process, retention, and shared rate limits.

## Backend walkthrough (V3)

Run `npm run demo:api` for a self-verifying HTTP scenario against an isolated server and an in-memory database. It starts with four baseline outcomes: anonymous inbox access returns 401, two same-key sends create one note, competing writes with the same revision return 200/409, and the audit trail has one receipt plus one mutation and no note text.

| Feature | Backend behavior |
| --- | --- |
| Retry-safe submissions | The same `Idempotency-Key` and trimmed text return the original 201 for 24 hours; `Idempotency-Replayed: true` identifies the replay. Reusing the key for different text returns 409. Replay of a removed note returns 410 while the key is retained. This is retry handling, not spam classification. |
| Revision checking | Mutating a note requires its last-read integer `revision`. A stale action returns HTTP 409 and the current revision. The browser reloads the note; it does not automatically redo the action. |
| Atomic data changes | A write transaction covers each note mutation and its audit event. The idempotency record, note, and receipt event are committed together. |
| Paginated owner inbox | `GET /api/inbox/page?view=flagged&q=demo&limit=5` performs search and filtering in SQLite and uses a stable indexed timestamp/ID cursor. Send the returned `nextCursor` with the same filters for the next page. It is a live list, not a snapshot. English letter case is folded by SQLite; Arabic is matched literally. |
| Owner dashboard | `/api/inbox/stats` returns live counters; `/api/inbox/audit` reads recent owner-visible events. Audit stores action, time, message ID and revision, not message bodies or IP addresses. It retains up to 500 local events and is not tamper-proof. |
| Upgrade from V2 | The startup migration adds revisions and new tables without resetting the existing inbox. Stop V2 and back up its local database before opening it in V3; do not run them against the same file. |

The [OpenAPI 3.1 file](openapi.json) documents the REST endpoints, request bodies and error statuses. It is also served at `/openapi.json`. The demo remains one owner on localhost. Idempotency records store a hash of the client-generated key, an optional internal message ID and an expiry, not a copy of the message. No source ZIP includes a runtime database.

## V4: collection access, triage, and owner sessions

- **Collection access.** Use the original public profile or turn on link-only intake. A collection link has an expiry (5–1440 minutes) and a quota (1–50 notes). The owner can revoke it. Its token is returned once, is not listed again, and only a digest is stored. Treat the URL as a bearer secret. It is still a localhost link for a fictional portfolio demo, not an internet sharing service.
- **One transaction, one slot.** Link status, note insertion, quota increment, submission-key record and the receipt audit event run in the same SQLite write transaction. With a one-slot link, two distinct competing sends produce one HTTP 201 and one HTTP 403. Retrying the accepted request with the same key acknowledges the old delivery even after the link is exhausted; it never consumes a second slot.
- **Review details.** File an active note under a category, set its priority, and add a short private note. High-priority filtering runs in SQLite. Saving review details requires the current revision. Audit entries contain an event and revision, not the original note or the owner’s private note.
- **Owner session management.** List current and other owner sessions and revoke individual other sessions. HTTP-only session cookies expire after 30 minutes idle or eight hours absolute, whichever comes first. Sessions themselves are process-local; restarting the server invalidates them. Session-list responses never contain cookie tokens.
- **Migration.** Back up your stopped app’s `.data` directory first. V4 upgrades the V2/V3 database location without resetting feedback, archive flags or reception settings. Expired collection link records are pruned when creating new links.

For a portfolio walkthrough, see [BACKEND-WALKTHROUGH.md](BACKEND-WALKTHROUGH.md). The 0.4.0 OpenAPI contract includes the new owner actions and public-link request header.
