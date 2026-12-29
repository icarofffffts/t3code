import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, type IsoDateTime } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as HermesImportService from "./HermesImportService.ts";

function populateHermesSqliteFixtures(
  hermesHome: string,
  workspaceDir: string,
  extraFolderDir: string,
  path: Path.Path,
): void {
  const pdb = new NodeSqlite.DatabaseSync(path.join(hermesHome, "projects.db"));
  pdb.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      primary_path TEXT,
      created_at INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE project_folders (
      project_id TEXT NOT NULL,
      path TEXT NOT NULL,
      label TEXT,
      is_primary INTEGER NOT NULL DEFAULT 0,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, path)
    );
    CREATE TABLE project_agents (
      project_id TEXT NOT NULL,
      profile TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, profile)
    );
  `);
  pdb
    .prepare(
      "INSERT INTO projects (id, slug, name, description, primary_path, created_at, archived) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run("p_1", "corvyx", "Corvyx", "Main project", workspaceDir, 1798500000, 0);
  pdb
    .prepare(
      "INSERT INTO projects (id, slug, name, description, primary_path, created_at, archived) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run("p_2", "corvyx-2", "Corvyx", null, workspaceDir, 1798500100, 0);
  pdb
    .prepare(
      "INSERT INTO project_folders (project_id, path, label, is_primary, added_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("p_1", workspaceDir, null, 1, 1798500000);
  pdb
    .prepare(
      "INSERT INTO project_folders (project_id, path, label, is_primary, added_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("p_1", extraFolderDir, "Contexto Extra", 0, 1798500050);
  pdb
    .prepare("INSERT INTO project_agents (project_id, profile, added_at) VALUES (?, ?, ?)")
    .run("p_1", "mika", 1798500000);
  pdb.close();

  const sdb = new NodeSqlite.DatabaseSync(path.join(hermesHome, "profiles", "mika", "state.db"));
  sdb.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      parent_session_id TEXT,
      title TEXT,
      profile_name TEXT,
      cwd TEXT,
      project_id TEXT,
      model TEXT,
      message_count INTEGER DEFAULT 0,
      started_at REAL NOT NULL,
      ended_at REAL,
      last_activity_at REAL
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_calls TEXT,
      tool_name TEXT,
      timestamp REAL NOT NULL,
      reasoning TEXT,
      reasoning_content TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      compacted INTEGER NOT NULL DEFAULT 0,
      display_order INTEGER
    );
  `);
  const insertSession = sdb.prepare(
    `INSERT INTO sessions (id, source, parent_session_id, title, profile_name, cwd, project_id, model, message_count, started_at, ended_at, last_activity_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertSession.run(
    "sess-parent",
    "local",
    null,
    "Planejamento de campanha",
    "mika",
    workspaceDir,
    "p_1",
    "grok-4.7",
    3,
    1798534000,
    null,
    1798534100,
  );
  insertSession.run(
    "sess-child",
    "subagent",
    "sess-parent",
    "Subagent: Pesquisa de hooks",
    "mika",
    workspaceDir,
    "p_1",
    "gpt-6",
    2,
    1798534050,
    1798534090,
    1798534090,
  );
  insertSession.run(
    "sess-push-noise",
    "push",
    null,
    "Push ping",
    "mika",
    workspaceDir,
    null,
    null,
    1,
    1798534010,
    null,
    1798534010,
  );
  insertSession.run(
    "sess-empty-acp",
    "acp",
    null,
    null,
    "mika",
    workspaceDir,
    null,
    null,
    0,
    1798534020,
    null,
    1798534020,
  );

  const insertMessage = sdb.prepare(
    `INSERT INTO messages (session_id, role, content, tool_calls, tool_name, timestamp, reasoning, reasoning_content, active, compacted, display_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`,
  );
  insertMessage.run(
    "sess-parent",
    "user",
    "Monte o plano de lançamento.",
    null,
    null,
    1798534001,
    null,
    null,
    1,
  );
  insertMessage.run(
    "sess-parent",
    "assistant",
    "Vou delegar a pesquisa de hooks e estruturar o plano.",
    JSON.stringify([{ function: { name: "delegate_task" } }]),
    null,
    1798534010,
    "Need to inspect existing campaign references first.",
    null,
    2,
  );
  insertMessage.run(
    "sess-parent",
    "tool",
    "Hooks coletados com sucesso.",
    null,
    "delegate_task",
    1798534020,
    null,
    null,
    3,
  );

  insertMessage.run(
    "sess-child",
    "user",
    "Pesquise 3 hooks fortes.",
    null,
    null,
    1798534051,
    null,
    null,
    1,
  );
  insertMessage.run(
    "sess-child",
    "assistant",
    "Aqui estão os 3 hooks validados.",
    null,
    null,
    1798534080,
    null,
    null,
    2,
  );

  insertMessage.run("sess-push-noise", "user", "heartbeat", null, null, 1798534011, null, null, 1);
  sdb.close();
}

describe("HermesImportService pure helpers", () => {
  it("filters noise sessions and orders parent sessions before children", () => {
    expect(HermesImportService.isNoiseHermesSession({ source: "push", message_count: 5 })).toBe(
      true,
    );
    expect(HermesImportService.isNoiseHermesSession({ source: "acp", message_count: 0 })).toBe(
      true,
    );
    expect(HermesImportService.isNoiseHermesSession({ source: "subagent", message_count: 2 })).toBe(
      false,
    );

    const ordered = HermesImportService.orderSessionsTopologically([
      { id: "child-2", parentSessionId: "child-1", startedAt: "2026-12-29T10:02:00.000Z" },
      { id: "child-1", parentSessionId: "root", startedAt: "2026-12-29T10:01:00.000Z" },
      { id: "root", parentSessionId: null, startedAt: "2026-12-29T10:03:00.000Z" },
    ]);
    expect(ordered.map((s) => s.id)).toEqual(["root", "child-1", "child-2"]);
  });

  it("converts Hermes messages with reasoning and optional tool summaries", () => {
    const converted = HermesImportService.convertHermesMessages({
      fallbackIso: "2026-12-29T10:00:00.000Z" as IsoDateTime,
      includeToolSummaries: true,
      rows: [
        {
          id: 1,
          session_id: "s1",
          role: "user",
          content: JSON.stringify([{ type: "text", text: "Olá Hermes" }]),
          tool_calls: null,
          tool_name: null,
          timestamp: 1798534000,
          reasoning: null,
          reasoning_content: null,
          active: 1,
          compacted: 0,
        },
        {
          id: 2,
          session_id: "s1",
          role: "assistant",
          content: "Resposta principal",
          tool_calls: JSON.stringify([{ function: { name: "read_file" } }]),
          tool_name: null,
          timestamp: 1798534005,
          reasoning: "Thinking...",
          reasoning_content: null,
          active: 1,
          compacted: 0,
        },
        {
          id: 3,
          session_id: "s1",
          role: "tool",
          content: "file contents",
          tool_calls: null,
          tool_name: "read_file",
          timestamp: 1798534006,
          reasoning: null,
          reasoning_content: null,
          active: 1,
          compacted: 0,
        },
      ],
    });
    expect(converted.map((m) => m.role)).toEqual(["user", "reasoning", "assistant", "assistant"]);
    expect(converted[0]?.text).toBe("Olá Hermes");
    expect(converted[2]?.text).toContain("[Hermes tool calls: read_file]");
    expect(converted[3]?.text).toContain("[Hermes Tool read_file]");
  });
});

describe("HermesImportService end-to-end", () => {
  it.effect(
    "discovers, reads agent brief, dry-runs, imports idempotently, and preserves parent->child lineage",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-import-test-" });
        const hermesHome = path.join(tempBase, "hermes");
        const stateDir = path.join(tempBase, "t3-state");
        const workspaceDir = path.join(tempBase, "corvyx-workspace");
        const extraFolderDir = path.join(tempBase, "extra-context");

        yield* fs.makeDirectory(path.join(hermesHome, "profiles", "mika", "memories"), {
          recursive: true,
        });
        yield* fs.makeDirectory(
          path.join(hermesHome, "profiles", "mika", "skills", "brand-voice"),
          { recursive: true },
        );
        yield* fs.makeDirectory(path.join(hermesHome, "profiles", ".deleted"), {
          recursive: true,
        });
        yield* fs.makeDirectory(stateDir, { recursive: true });
        yield* fs.makeDirectory(workspaceDir, { recursive: true });
        yield* fs.makeDirectory(extraFolderDir, { recursive: true });

        yield* fs.writeFileString(
          path.join(hermesHome, "profiles", "mika", "SOUL.md"),
          "# Mika\nYou are Mika, the creative strategist.",
        );
        yield* fs.writeFileString(
          path.join(hermesHome, "profiles", "mika", "memories", "MEMORY.md"),
          "- Always use concise Brazilian Portuguese.",
        );
        yield* fs.writeFileString(
          path.join(hermesHome, "profiles", "mika", "memories", "MEMORY.md.lock"),
          "lock",
        );
        yield* fs.writeFileString(
          path.join(hermesHome, "profiles", "mika", "skills", "brand-voice", "SKILL.md"),
          "---\nname: brand-voice\ndescription: Brand voice guidelines\n---\nKeep copy crisp.",
        );

        populateHermesSqliteFixtures(hermesHome, workspaceDir, extraFolderDir, path);

        const writtenEvents: OrchestrationV2DomainEvent[] = [];
        const createdThreads = new Map<string, { projectId: ProjectId; title: string }>();
        const createdProjects = new Map<string, Project>();

        const inMemoryDeps: HermesImportService.HermesImportDeps = {
          projects: {
            bootstrap: (input) =>
              Effect.sync(() => {
                const existing = [...createdProjects.values()].find(
                  (p) => p.workspaceRoot.toLowerCase() === input.workspaceRoot.toLowerCase(),
                );
                if (existing) return { project: existing, created: false };
                const nowIso = "2026-12-29T12:00:00.000Z" as IsoDateTime;
                const project: Project = {
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                  repositoryIdentity: null,
                  faviconPath: null,
                  defaultModelSelection: null,
                  defaultThreadEnvMode: null,
                  projectIcon: null,
                  scripts: [],
                  trackedFolders: [],
                  pinnedAt: null,
                  archivedAt: null,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  deletedAt: null,
                };
                createdProjects.set(project.id, project);
                return { project, created: true };
              }),
            update: (input) =>
              Effect.sync(() => {
                const existing = createdProjects.get(input.projectId)!;
                const updated: Project = {
                  ...existing,
                  trackedFolders: [
                    ...(existing.trackedFolders ?? []),
                    ...(input.trackFolders ?? []),
                  ],
                };
                createdProjects.set(updated.id, updated);
                return updated;
              }),
            getById: (projectId) =>
              Effect.sync(() => Option.fromNullishOr(createdProjects.get(projectId))),
            getByWorkspaceRoot: (workspaceRoot) =>
              Effect.sync(() =>
                Option.fromNullishOr(
                  [...createdProjects.values()].find(
                    (p) => p.workspaceRoot.toLowerCase() === workspaceRoot.toLowerCase(),
                  ),
                ),
              ),
            snapshot: Effect.sync(() => ({
              projects: [...createdProjects.values()],
              updatedAt: "2026-12-29T12:00:00.000Z" as IsoDateTime,
            })),
          },
          threads: {
            getThreadShell: (threadId) =>
              Effect.sync(() => {
                const found = createdThreads.get(threadId);
                return found
                  ? ({ id: threadId, projectId: found.projectId, title: found.title } as never)
                  : null;
              }),
          },
          eventSink: {
            write: (input) =>
              Effect.sync(() => {
                for (const event of input.events) {
                  writtenEvents.push(event);
                  if (event.type === "thread.created") {
                    createdThreads.set(event.threadId, {
                      projectId: event.payload.projectId,
                      title: event.payload.title,
                    });
                  }
                }
                return { lastSequence: writtenEvents.length } as never;
              }),
          },
        };

        const service = yield* HermesImportService.makeWithDeps(inMemoryDeps).pipe(
          Effect.provide(ServerConfig.layerTest(workspaceDir, stateDir)),
        );

        const discovered = yield* service.discover({ hermesHome });
        expect(discovered.selectedHome).toBe(hermesHome);
        expect(discovered.projects).toHaveLength(2);
        const mika = discovered.profiles.find((p) => p.name === "mika");
        expect(mika?.hasSoul).toBe(true);
        expect(mika?.memoryFiles).toEqual(["MEMORY.md"]);
        expect(mika?.skillNames).toEqual(["brand-voice"]);
        expect(mika?.importableSessionCount).toBe(2);
        expect(mika?.childSessionCount).toBe(1);

        const agent = yield* service.getAgent({ hermesHome, profileName: "mika" });
        expect(agent.soul).toContain("creative strategist");
        expect(agent.memories[0]?.name).toBe("MEMORY.md");
        expect(agent.delegationBrief).toContain("Hermes Agent Profile: mika");

        const preview = yield* service.importFromHermes({ hermesHome, dryRun: true });
        expect(preview.dryRun).toBe(true);
        expect(preview.projects.createdCount).toBe(1);
        expect(preview.agents.importedCount).toBe(1);
        expect(preview.conversations.importedCount).toBe(2);
        expect(preview.conversations.parentChildLinksPreserved).toBe(1);
        expect(writtenEvents).toHaveLength(0);

        const firstRun = yield* service.importFromHermes({ hermesHome });
        expect(firstRun.dryRun).toBe(false);
        expect(firstRun.projects.createdCount).toBe(1);
        expect(firstRun.projects.items[0]?.hermesProjectIds).toEqual(["p_1", "p_2"]);
        expect(firstRun.projects.items[0]?.trackedFoldersAdded).toBe(1);
        expect(firstRun.agents.importedCount).toBe(1);
        expect(firstRun.conversations.importedCount).toBe(2);
        expect(firstRun.conversations.skippedNoiseCount).toBe(2);
        expect(firstRun.conversations.parentChildLinksPreserved).toBe(1);

        expect(yield* fs.exists(firstRun.agents.globalCatalogPath)).toBe(true);
        expect(
          yield* fs.exists(path.join(workspaceDir, ".agents", "skills", "hermes-mika", "SKILL.md")),
        ).toBe(true);
        expect(
          yield* fs.exists(path.join(workspaceDir, ".agents", "skills", "brand-voice", "SKILL.md")),
        ).toBe(true);
        expect(yield* fs.exists(path.join(workspaceDir, ".agents", "HERMES_AGENTS.md"))).toBe(true);

        const threadCreatedEvents = writtenEvents.filter((e) => e.type === "thread.created");
        expect(threadCreatedEvents).toHaveLength(2);
        const parentEvent = threadCreatedEvents.find((e) =>
          e.payload.title.includes("Planejamento de campanha"),
        );
        const childEvent = threadCreatedEvents.find((e) =>
          e.payload.title.includes("Pesquisa de hooks"),
        );
        expect(parentEvent?.payload.lineage.parentThreadId).toBeNull();
        expect(childEvent?.payload.lineage.parentThreadId).toBe(parentEvent?.threadId);
        expect(childEvent?.payload.lineage.relationshipToParent).toBe("subagent");
        expect(childEvent?.payload.lineage.rootThreadId).toBe(parentEvent?.threadId);

        const secondRun = yield* service.importFromHermes({ hermesHome });
        expect(secondRun.projects.createdCount).toBe(0);
        expect(secondRun.projects.reusedCount).toBe(1);
        expect(secondRun.conversations.importedCount).toBe(0);
        expect(secondRun.conversations.skippedExistingCount).toBe(2);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
