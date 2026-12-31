# Contributing to Nashra

Thanks for helping Arabic-first publishing grow!

## Ground rules

- **Never commit real subscriber data** — no real emails, names, tokens, or database files. Demo data must stay clearly fictional.
- Keep dependencies minimal (react, react-dom, express, qrcode). Discuss new ones in an issue first.
- Arabic-first UI: new strings in Arabic, RTL-safe layouts, English only for code/comments/docs.
- Honest scope: log-only sending must stay clearly labeled until a real provider is wired and tested.

## Workflow

```bash
npm install
npm run dev          # API :4000, web :5173
npm run typecheck    # strict, zero errors
npm test             # domain + API tests
npm run build
```

- Add tests for engine changes in `server/tests/domain.test.ts` and API changes in `server/tests/api.test.ts`.
- Every tenant query must be scoped by `publication_id`.
- Small, focused pull requests with a clear description (Arabic or English both welcome).
