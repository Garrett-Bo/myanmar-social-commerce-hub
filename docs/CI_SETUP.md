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
```

4. Commit to main. CI then runs on every push to main and every PR:
   install, typecheck, lint, test.

Notes:
- `npm ci` needs `package-lock.json` committed and in sync. After the
  Phase 5 dependency changes, run `npm install` once locally and commit
  the updated lockfile, or CI will fail on lock mismatch.
- First CI run may fail on existing type/lint errors in prototype code.
  That is the gate working: fix errors in small PRs, do not disable CI.
