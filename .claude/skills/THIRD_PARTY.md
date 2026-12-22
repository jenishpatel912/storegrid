# Third-party skills

Every skill here was read in full before it was added. Update one only by reading the new version first.

| Skill | Source | Commit | License | Local changes |
|---|---|---|---|---|
| `nestjs` | [nestjs/agent-skills](https://github.com/nestjs/agent-skills) `plugins/nestjs/skills/nestjs` | `5e70f0b` (2026-12-09) | MIT | Added a StoreGrid note at the top. Replaced the NestJS Observe setup paragraph: we always pass `--no-observe` and use OpenTelemetry/Jaeger instead |
| `nestjs-feature` | [nestjs/agent-skills](https://github.com/nestjs/agent-skills) `plugins/nestjs/skills/nestjs-feature` | `5e70f0b` (2026-12-09) | MIT | Added a StoreGrid note at the top listing where our approved plans differ (module folders, other modules' tables, no Observe) |
| `nestjs-testing` | [nestjs/agent-skills](https://github.com/nestjs/agent-skills) `plugins/nestjs/skills/nestjs-testing` | `5e70f0b` (2026-12-09) | MIT | None |
| `systematic-debugging` | [obra/superpowers](https://github.com/obra/superpowers) `skills/systematic-debugging` | `522986d` (2026-12-11) | MIT | None. It mentions `superpowers:test-driven-development`, which is not installed |
| `verification-before-completion` | [obra/superpowers](https://github.com/obra/superpowers) `skills/verification-before-completion` | `522986d` (2026-12-11) | MIT | None |

Our own skills: `explain`.

## Considered and not added (yet)

| Skill | Why not |
|---|---|
| `nestjs-auth`, `nestjs-data`, `nestjs-production` (nestjs/agent-skills) | Not needed yet. `nestjs-data` covers Drizzle/TypeORM, not Prisma |
| `brainstorming`, `writing-plans` (obra/superpowers) | Tied to the rest of the superpowers workflow (its own doc folders, sub-agent execution, a local web server). Our own plan process replaces them |
| `skill-creator` (anthropics/skills) | Large Python evaluation tooling; more than we need for small project skills |
