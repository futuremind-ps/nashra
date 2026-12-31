# Nashra · نشرة

[![CI](https://github.com/futuremind-ps/nashra/actions/workflows/ci.yml/badge.svg)](https://github.com/futuremind-ps/nashra/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)

**The Arabic-first newsletter platform. Write, grow your list, own your audience.**

Nashra is a self-hosted newsletter system built Arabic-first (full RTL): double opt-in subscribers, smart segments, a Markdown-lite editor with an Arabic readability score and subject-line spam check, scheduling, signed open/click tracking, bounce suppression, a public archive page with QR, and honest analytics — growth, churn, unique open/click rates and top links.

> **Honest scope:** in v0.1 sending is a **log-only abstraction**. Every send, test-send and confirmation is recorded in the send log; no real email leaves the server. Wire SMTP/SES/Resend behind the single `logSend` function in `server/src/app.ts` to go live — nothing else changes. Because of this, the public subscribe flow shows the confirmation link on screen instead of emailing it.

## Features

- 📬 **Subscriber lifecycle** — double opt-in with expiring single-use tokens, unsubscribe links, hard-bounce/complaint suppression, soft-bounce suppression after 3, reactivation through confirmation, complained addresses never revive.
- 🎯 **Segments** — tag / status / source / engagement / never-opened / join-date rules with ALL/ANY matching and live member preview; sends target a segment or all active subscribers, always excluding suppressed.
- ✍️ **Editor** — Markdown-lite (headings, bold, lists, quotes, links) with safe HTML rendering, live preview, Arabic readability score (sentence/word length), reading time, and a subject-line checker (length, emoji, shouting, Arabic+English spam words).
- 🕐 **Scheduling** — draft → scheduled → sending → sent → archived state machine, due-issue scheduler endpoint, test-send log.
- 📊 **Analytics** — unique open/click rates, click-to-open, top links, 30/60-day growth series, churn, sources and tags; signed tracking pixel + click redirects (HMAC tokens, tamper-proof).
- 🌐 **Public page** — `/read/:slug` archive + subscribe form (rate-limited), per-issue reading pages, QR code for print, confirm/unsubscribe pages.
- 📥 **Import/export** — CSV import with header detection (English/Arabic), dedupe and invalid-row report; subscriber and issue-report CSV exports with UTF-8 BOM for Excel.
- 🔐 **Accounts** — scrypt password hashing, HS256 tokens, strict per-publication data isolation, audit log, notifications (send) log.
- 📱 **PWA** — installable, Arabic RTL, ink-black + coral editorial identity, responsive with mobile layout.

## Engine

The pure, dependency-free engine in `server/src/domain.ts` implements: Arabic normalization, the subscriber lifecycle state machine, segment matching, unique-engagement stats, growth/churn series, Arabic readability, subject checks, issue state machine, HMAC tracking tokens, safe Markdown-lite rendering, and CSV import parsing. It is covered by unit tests; the API by integration tests (45+ tests total).

## Quick start

```bash
npm install
npm run dev        # API :4000, web http://localhost:5173
```

Demo (fictional data, seeded on first run): `demo@nashra.app` / `demo1234` — public page at `/read/qahwa`.
Disable the seed with `SEED_DEMO=0`.

Production:

```bash
npm run build
JWT_SECRET="a-long-random-secret" npm start   # http://localhost:4000
# or
docker compose up --build
```

## API (selected)

| Method | Path | Description |
|---|---|---|
| POST | `/api/auth/register` · `/api/auth/login` | Create publication / sign in |
| GET/PUT | `/api/me` · `/api/settings` | Publication setup (slug, double opt-in, welcome) |
| GET | `/api/dashboard` · `/api/analytics` | KPIs, growth, engagement, top links |
| CRUD | `/api/subscribers` (+ `/import`, `/export.csv`, `/:id/action`) | List management, bounce/unsubscribe actions |
| CRUD | `/api/segments` (+ `/preview`) | Audience segments |
| CRUD | `/api/issues` (+ `/analyze`, `/:id/test-send`, `/:id/schedule`, `/:id/send`, `/:id/archive`) | Writing & sending |
| POST | `/api/scheduler/run` | Send due scheduled issues |
| GET | `/api/campaigns` · `/api/reports/issues.csv` | Send history & report |
| GET | `/api/public/:slug` · `/api/public/:slug/issues/:issueSlug` | Public archive |
| POST | `/api/public/:slug/subscribe` · `/api/public/confirm/:token` · `/api/public/unsubscribe/:token` | Public lifecycle |
| GET | `/api/track/open/:sendId/:token` · `/api/track/click/:sendId/:token?u=` | Signed tracking |

## Stack

React 19 + Vite + TypeScript strict · Express 4 + TypeScript strict · SQLite via Node's built-in `node:sqlite` (WAL, foreign keys, versioned migrations) · dependencies only `react`, `react-dom`, `express`, `qrcode`.

## Roadmap

- Real sending providers (SMTP/SES/Resend) behind `logSend`, with bounce/complaint webhooks
- Paid subscriptions, referral program, A/B subject testing
- Custom domains, team roles, automations (welcome series)
- Richer editor (images, buttons, templates)

## Limitations

- **No real email in v0.1** — sending is log-only by design; confirmation links are shown on screen.
- One publication per account; no team roles yet.
- Open tracking depends on image loading (Apple MPP etc. can inflate opens) — click rate is the truer signal.
- Readability score is a heuristic, not a linguistic model.
- Session token in `localStorage`; serve over HTTPS in production.
- Demo data is fictional and labeled as such.

## License

MIT © FutureMind Technologies. See [LICENSE](LICENSE), [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md).
Arabic README: [README.ar.md](README.ar.md).
