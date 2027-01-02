# Cleanup — done in topics 35-40 (Bo approved deletion 2027-01-02)

- [x] Duplicate master plan: `docs/IMPROVED_MASTER_PLAN.md` deleted
      (byte-identical to `MASTER_PLAN.md`, which is kept).
- [x] `data/db.json` (627KB committed mock database) deleted; demo mode
      re-seeds locally and `data/` stays gitignored. If it ever held
      real customer data, history rewrite + rotation is still a
      separate discussion — deleting from HEAD does not purge history.
- [x] Stale Supabase docs/migrations deleted (`docs/SUPABASE_SETUP.md`,
      `supabase/migrations/001-009`). Historical note: the project
      started on Supabase Auth/RLS, then moved to own email+password
      auth + direct Postgres (`docs/OWN_AUTH.md`, `db/schema.sql`,
      `db/migrations/`). Do not resurrect the Supabase setup.
- [~] `.agents/` teamwork folder: PARTIAL. The GitHub API available to
      Muse deletes one file per approved call (219 files), so only a
      few were removed in the PR. `.agents/` is now gitignored.
      Bo, one local command finishes it:
      `git rm -r --cached .agents && git commit -m "chore: remove .agents"`
      (or delete the folder and commit). Nothing in the app imports it.
- [x] Giant files split (topic 36): agent format/extract helpers,
      township data, inbox simulator, billing shared, channel platform
      copy — all re-exported, no behaviour change.
- [ ] Other oversized docs: `TEST_INFRA.md`, `ARCHITECTURE_PLAN.md`,
      `PROJECT.md` — consolidate later; not deleted (unique content).
- [ ] Screenshots + live demo link in README once deployed (real ones only).
