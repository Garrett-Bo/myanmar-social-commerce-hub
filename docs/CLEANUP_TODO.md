# Cleanup TODO — awaiting Bo confirmation

Nothing below has been deleted. Each item needs Bo's explicit OK first.

- [ ] Duplicate master plan: `MASTER_PLAN.md` (125KB) and
      `docs/IMPROVED_MASTER_PLAN.md` — keep one, archive/remove the other.
- [ ] `.agents/` teamwork folder committed to repo — move out or delete.
- [ ] `data/db.json` (627KB committed mock database) — delete from repo
      (already gitignored for future). If it ever held real customer data,
      history rewrite + rotation discussion needed.
- [ ] Other oversized docs: `TEST_INFRA.md`, `ARCHITECTURE_PLAN.md`,
      `PROJECT.md` — consolidate into docs/P1_PLAN.md + README.
- [ ] Split giant files: `src/app/page.tsx` (~32KB inbox UI) into
      components; `src/lib/gemini-agent.ts` (~42KB) into modules.
- [ ] Screenshots + live demo link in README once deployed (real ones only).
- [ ] Dependabot config (`.github/dependabot.yml`) — also needs Bo to add
      manually if workflow-folder permission stays blocked.
