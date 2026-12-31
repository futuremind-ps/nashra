# Security Policy

## Reporting

Please report vulnerabilities privately to the FutureMind Technologies maintainers (via GitHub security advisories on this repository) rather than opening a public issue. We aim to respond within a few days.

## Operator notes

- Set a strong `JWT_SECRET` in production — it signs session tokens and open/click tracking tokens. Rotating it invalidates existing sessions and tracking links.
- Serve over HTTPS; session tokens are stored in `localStorage`.
- Subscriber emails are personal data: restrict database access, back up encrypted, and honor unsubscribe/suppression state. Never export lists to third parties without consent.
- Confirm/unsubscribe tokens are random and single-purpose; confirmation links expire after 7 days.
- Public endpoints are rate-limited in-memory; put a reverse proxy with rate limiting in front for serious deployments.
- Sending is log-only in v0.1. When wiring a real provider, verify SPF/DKIM/DMARC and handle bounce/complaint webhooks into the suppression actions.
