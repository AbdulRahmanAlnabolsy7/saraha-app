# Saraha | Backend interview demo

**One-line pitch:** A local anonymous-feedback API that admits messages through expiring links, prevents duplicate writes, and rejects conflicting review actions.

## Show three real outcomes

1. **Atomic quota:** Create a collection link limited to one note. Submit one note, then show that a second distinct submit returns **403**. In the test suite, start both requests together: one succeeds with **201**, the other is rejected. A retry of the original key does not consume another slot.
2. **Review workflow:** Open a note, change its category, mark it high priority, and add a fictional owner note. Show the server-side priority filter and the audit event. To discuss concurrency, reproduce two edits using the same revision: **200** and **409**; the losing client receives the current revision.
3. **Session lifecycle:** Sign in twice. Revoke the other session from the owner UI. Its next private request returns **401**, while the first session still gets **200**.

## Explain the design

- Node.js HTTP routes validate requests and distinguish visitor from owner operations. The SQLite layer owns state transitions and uses prepared parameters.
- A collection token provides scoped visitor access, not an owner session. It is generated with cryptographic randomness and stored as a digest. Anonymous means the recipient does not get sender identity; temporary rate-limit buckets use connection IP addresses.
- SQLite transactions tie the audit trail to actual changes. The keyset cursor uses indexed timestamp and ID ordering. Message revisions prevent silent overwrites by a stale UI.
- The demo is intentionally loopback-only and single-owner. Do not claim that local testing establishes production scale, passed penetration tests or live customers. Before public deployment, discuss multi-user isolation, recovery, shared rate limits and metrics, operational retention, and abuse response.

Run `npm test`, `npm run demo:api`, and inspect `openapi.json`. Use only fictional feedback in a recorded demo. Describe your personal contribution accurately and be prepared to explain any feature you present.
