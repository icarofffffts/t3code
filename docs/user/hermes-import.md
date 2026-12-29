# Importing Nous Hermes Agents & Conversations

T3 Code (fork) includes native MCP tools to discover and idempotently import an entire **Nous Research Hermes** setup—projects, multi-agent profile chains, memories, skills, and conversation trees with parent/child subagents—directly into T3 Code.

## Tools

| Tool               | Purpose                                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hermes_discover`  | Auto-detects Hermes Desktop (`%LOCALAPPDATA%\hermes` on Windows, `~/Library/Application Support/hermes` on macOS) and Hermes CLI (`~/.hermes`), listing `projects.db` entries, agent profiles (`SOUL.md`, `memories/`, `skills/`), and importable sessions. |
| `hermes_import`    | Idempotently imports selected (or all) Hermes projects, agent chains, and conversations with parent → child subagent lineage (`parent_session_id` → `lineage.parentThreadId`). Supports `dryRun: true`.                                                     |
| `hermes_agent_get` | Reads a specific Hermes agent profile (`SOUL.md`, `MEMORY.md`, `USER.md`, skills, assigned projects) and returns a ready-to-use `delegationBrief` for `delegate_task` or `invoke_subagent`.                                                                 |

## What gets imported

1. **Projects (`projects.db`)**:
   - Deduplicates Hermes projects sharing the same `primary_path` and creates or reuses matching T3 Code projects via `ProjectService`.
   - Tracks additional `project_folders` on the corresponding T3 Code project.
2. **Agent Chain (`profiles/*`)**:
   - Copies each profile's `SOUL.md`, `memories/` (`MEMORY.md`, `USER.md`, etc., excluding `.lock` files), and `skills/` into `<T3_STATE_DIR>/hermes-agents/<profile>/`.
   - Installs a ready-to-use persona skill (`SKILL.md` as `hermes-<profile>`) and custom Hermes skills into `<workspace>/.agents/skills/` for every project linked to that agent (plus any explicit `targetWorkspaceRoot`).
   - Writes a consolidated `HERMES_AGENTS.md` index linking every agent profile, its memories, skills, and assigned projects.
3. **Conversations & Subagent Chains (`state.db`)**:
   - Reads both root (`default`) and per-profile `profiles/<name>/state.db` databases in read-only mode.
   - Filters out background notification/stub noise (`source='push'` and 0-message sessions) unless `includeNoiseSources: true`.
   - Topologically imports parent sessions before child sessions so Hermes subagent trees (`parent_session_id`) become real T3 Code subagent lineages (`relationshipToParent: "subagent"`).
   - Uses deterministic `thread:hermes:<hash>` IDs (`historyOrigin: "v1_import"`), so running `hermes_import` again only imports new conversations and never duplicates existing ones.

## Quick example

1. Preview what is available:
   - Call `hermes_discover({})` to inspect detected Hermes homes, profiles, projects, and session counts.
   - Call `hermes_import({ dryRun: true })` to preview the exact projects, agents, and conversations that will be imported.
2. Run the import:
   - Call `hermes_import({})` to import all projects, active agent profiles, and real conversations from the default Hermes Desktop home.
   - Or filter a specific agent family: `hermes_import({ profiles: ["mika", "corvyx-lucas", "corvyx-alice"] })`.
3. Delegate to an imported Hermes specialist:
   - Call `hermes_agent_get({ profileName: "mika" })` and pass `delegationBrief` to `delegate_task` or `invoke_subagent`.
