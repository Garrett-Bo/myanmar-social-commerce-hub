# CI setup (manual, one minute)

Muse's GitHub integration cannot create workflow files
(`403 Resource not accessible by integration` on `.github/workflows/ci.yml`),
so Bo adds this file once by hand:

1. GitHub repo -> Add file -> Create new file
2. Name it `.github/workflows/ci.yml`
3. Paste exactly:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  quality:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_USER: shweshop
          POSTGRES_PASSWORD: shweshop-ci
          POSTGRES_DB: shweshop_ci
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U shweshop"
          --health-interval 5s
          --health-timeout 5s
          --health-retries 10
    env:
      DATABASE_URL: postgres://shweshop:shweshop-ci@localhost:5432/shweshop_ci
      SESSION_SECRET: ci-only-secret-ci-only-secret-ci-only
      CHANNEL_SECRET_KEY: ci-only-channel-key-ci-only-channel
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm run lint
      - run: npm test
      - run: npm run db:migrate
      - run: npm run db:migrate
      - run: npm run db:migrate -- --status
      - run: npm run test:integration
      - run: npm run db:seed
      - run: npm run build
```

4. Commit to main. CI then runs on every push to main and every PR:
   install, typecheck, lint, unit + script tests, migrations twice
   (idempotency), migration status, Postgres integration smoke test
   (migration 011 objects), seed, and a production build.

Notes:
- `npm ci` needs `package-lock.json` committed and in sync. Run
  `npm install` once locally and commit the updated lockfile, or CI
  will fail on lock mismatch.
- The CI `SESSION_SECRET`/`CHANNEL_SECRET_KEY` above are throwaway
  values for the test database only — never reuse them in production.
- First CI run may fail on existing type/lint errors in prototype
  code. That is the gate working: fix errors in small PRs, do not
  disable CI.
