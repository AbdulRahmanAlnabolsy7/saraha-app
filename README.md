# Saraha App

Saraha is a portfolio prototype for anonymous feedback. A visitor opens a demo profile link and leaves a message without signing in. The recipient opens a password-protected inbox, where they can flag a message, clear the demo inbox, or pause new submissions.

## Run locally

Requires Node.js 22 or newer. No database, package installation, or external service is needed.

```sh
npm start
```

1. Open the public profile printed in the terminal and send fictional feedback.
2. Open the private inbox link printed in the terminal and sign in using the generated demo password.
3. Verify the new message, flag it, and pause reception. Reopen the public profile to see it stop accepting feedback.

The server only listens on the loopback interface. Set `PORT` if port 4173 is busy. Optionally set `SARAHA_DEMO_PASSWORD` to a disposable password of at least 12 characters. Never use a password you use elsewhere.

```sh
npm test
```

## Implementation and boundaries

- Dependency-free Node.js HTTP server, responsive HTML/CSS, and browser JavaScript.
- A visitor's identity isn't shown to the recipient. There is no claim of anonymity against network operators or server operators; the server's temporary rate limits use connection IPs.
- Inbox access requires a time-limited, random, HTTP-only session cookie. The server accepts JSON same-origin writes and limits sign-in attempts and feedback bursts. Messages are rendered as text, not HTML.
- The demo begins with one fictional account and sample message. All messages, sessions, preferences, and reports live in memory and reset on restart. Flagging is local only: it doesn't contact moderators or third parties.
- Not ready for public deployment. A production version would need HTTPS, real accounts and recovery, an abuse-handling workflow, persistent storage with a retention policy, and shared rate limits. Avoid real user data or sensitive messages in this demo.
