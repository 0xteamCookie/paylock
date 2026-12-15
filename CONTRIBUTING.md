# Contributing

Paylock was built for a hackathon, but fixes and new test cases are welcome.

## Set up

```bash
npm ci
cp .env.example .env
npm run typecheck
npm test
npm run eval
```

None of these make a model call or need keys. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) describes the packages and conventions.

## Pull requests

- Branch from `main`, keep a change small and use Conventional Commits (`fix(core): ...`, `docs: ...`).
- Run `npm run typecheck`, `npm test` and `npm run eval` before you open the PR. CI runs the same.
- A change to a check needs a test. A change to a decision needs a case in `cases/` with an `expected.json`.
- Use synthetic data only. Do not commit keys, real bank details or real invoices.

## Adding a test case

Follow [docs/RUBRIC.md](docs/RUBRIC.md) and the formats in [docs/INPUT.md](docs/INPUT.md). `npm run new-case -- --seed 7 --out cases/x` generates a case folder to start from.
