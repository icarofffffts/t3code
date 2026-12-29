import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";

import {
  CommandId,
  EventId,
  ProjectId,
  ThreadId,
  type IsoDateTime,
} from "@t3tools/contracts/baseSchemas";
import {
  HermesImportError,
  type HermesAgentGetInput,
  type HermesAgentGetResult,
  type HermesDiscoverInput,
  type HermesDiscoverResult,
  type HermesHomeCandidate,
  type HermesImportInput,
  type HermesImportResult,
  type HermesImportedAgentItem,
  type HermesImportedConversationItem,
  type HermesImportedProjectItem,
  type HermesProfileSummary,
  type HermesProjectSummary,
  type HermesSessionSummary,
} from "@t3tools/contracts/hermesImport";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";

const IMPORT_EVENT_PREFIX = "hermes-import:v1";
const NOISE_SOURCES = new Set(["push"]);
const MAX_IMPORTED_MESSAGES_PER_SESSION = 300;
const MAX_SINGLE_MESSAGE_CHARS = 32_000;
const MAX_TOOL_SUMMARY_CHARS = 1_600;
const MAX_MEMORY_FILE_CHARS = 64_000;

interface RawHermesSessionRow {
  readonly id: string;
  readonly source: string | null;
  readonly parent_session_id: string | null;
  readonly title: string | null;
  readonly profile_name: string | null;
  readonly cwd: string | null;
  readonly project_id: string | null;
  readonly model: string | null;
  readonly message_count: number | null;
  readonly started_at: number | null;
  readonly ended_at: number | null;
  readonly last_activity_at: number | null;
}

interface RawHermesMessageRow {
  readonly id: number;
  readonly session_id: string;
  readonly role: string;
  readonly content: string | null;
  readonly tool_calls: string | null;
  readonly tool_name: string | null;
  readonly timestamp: number | null;
  readonly reasoning: string | null;
  readonly reasoning_content: string | null;
  readonly active: number | null;
  readonly compacted: number | null;
}

interface RawHermesProjectRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  readonly primary_path: string | null;
  readonly archived: number | null;
}

interface RawHermesProjectFolderRow {
  readonly project_id: string;
  readonly path: string;
  readonly label: string | null;
  readonly is_primary: number | null;
}

interface RawHermesProjectAgentRow {
  readonly project_id: string;
  readonly profile: string;
}

export interface HermesImportContext {
  readonly fallbackProjectId?: ProjectId | undefined;
  readonly fallbackWorkspaceRoot?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
}

function unixSecondsToIso(
  seconds: number | null | undefined,
  fallbackIso: IsoDateTime,
): IsoDateTime {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return fallbackIso;
  }
  const ms = seconds > 1e12 ? Math.trunc(seconds) : Math.trunc(seconds * 1000);
  const parsed = DateTime.make(ms);
  return Option.isSome(parsed) ? (DateTime.formatIso(parsed.value) as IsoDateTime) : fallbackIso;
}

function sanitizeSlug(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "agent";
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[... truncated ${text.length - maxChars} chars during Hermes import]`;
}

function extractMessageText(content: string | null): string {
  if (!content) return "";
  const trimmed = content.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const parts = parsed
          .map((item) => {
            if (typeof item === "string") return item;
            if (item && typeof item === "object") {
              const record = item as Record<string, unknown>;
              if (typeof record.text === "string") return record.text;
              if (typeof record.content === "string") return record.content;
            }
            return "";
          })
          .filter((part) => part.trim().length > 0);
        if (parts.length > 0) return parts.join("\n");
      } else if (parsed && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        if (typeof record.text === "string") return record.text;
        if (typeof record.content === "string") return record.content;
      }
    } catch {
      // Plain text that happens to start with [ or {
    }
  }
  return trimmed;
}

function summarizeToolCalls(toolCallsJson: string | null): string {
  if (!toolCallsJson) return "";
  try {
    const parsed: unknown = JSON.parse(toolCallsJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return "";
    const names = parsed
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const fn = record.function as Record<string, unknown> | undefined;
        if (fn && typeof fn.name === "string") return fn.name;
        if (typeof record.name === "string") return record.name;
        return null;
      })
      .filter((name): name is string => name !== null);
    if (names.length === 0) return "";
    return `[Hermes tool calls: ${names.join(", ")}]`;
  } catch {
    return "";
  }
}

export function isNoiseHermesSession(
  row: Pick<RawHermesSessionRow, "source" | "message_count">,
): boolean {
  const source = (row.source ?? "").trim().toLowerCase();
  if (NOISE_SOURCES.has(source)) return true;
  if ((row.message_count ?? 0) <= 0) return true;
  return false;
}

export function orderSessionsTopologically<
  T extends {
    readonly id: string;
    readonly parentSessionId: string | null;
    readonly startedAt: string;
  },
>(sessions: ReadonlyArray<T>): ReadonlyArray<T> {
  const byId = new Map<string, T>();
  for (const session of sessions) {
    byId.set(session.id, session);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: T[] = [];

  const visit = (session: T): void => {
    if (visited.has(session.id) || visiting.has(session.id)) return;
    visiting.add(session.id);
    if (session.parentSessionId) {
      const parent = byId.get(session.parentSessionId);
      if (parent) visit(parent);
    }
    visiting.delete(session.id);
    visited.add(session.id);
    ordered.push(session);
  };

  const sorted = [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const session of sorted) {
    visit(session);
  }
  return ordered;
}

export function convertHermesMessages(input: {
  readonly rows: ReadonlyArray<RawHermesMessageRow>;
  readonly fallbackIso: IsoDateTime;
  readonly includeToolSummaries: boolean;
}): ReadonlyArray<ImportedHistory.ImportedHistoryMessage> {
  const messages: ImportedHistory.ImportedHistoryMessage[] = [];
  for (const row of input.rows) {
    if (row.active === 0 || row.compacted === 1) continue;
    const role = row.role.trim().toLowerCase();
    const createdAt = unixSecondsToIso(row.timestamp, input.fallbackIso);

    const reasoningText = (row.reasoning ?? row.reasoning_content ?? "").trim();
    if (role === "assistant" && reasoningText.length > 0) {
      messages.push({
        role: "reasoning",
        text: truncateText(reasoningText, MAX_SINGLE_MESSAGE_CHARS),
        createdAt,
      });
    }

    if (role === "user") {
      const text = extractMessageText(row.content);
      if (text.length > 0) {
        messages.push({
          role: "user",
          text: truncateText(text, MAX_SINGLE_MESSAGE_CHARS),
          createdAt,
        });
      }
      continue;
    }

    if (role === "assistant") {
      const body = extractMessageText(row.content);
      const toolSummary = input.includeToolSummaries ? summarizeToolCalls(row.tool_calls) : "";
      const combined = [body, toolSummary].filter((part) => part.length > 0).join("\n\n");
      if (combined.length > 0) {
        messages.push({
          role: "assistant",
          text: truncateText(combined, MAX_SINGLE_MESSAGE_CHARS),
          createdAt,
        });
      }
      continue;
    }

    if (role === "tool" && input.includeToolSummaries) {
      const body = extractMessageText(row.content);
      if (body.length > 0) {
        const label = row.tool_name ? `Tool ${row.tool_name}` : "Tool result";
        messages.push({
          role: "assistant",
          text: `[Hermes ${label}]\n${truncateText(body, MAX_TOOL_SUMMARY_CHARS)}`,
          createdAt,
        });
      }
    }
  }

  if (messages.length <= MAX_IMPORTED_MESSAGES_PER_SESSION) {
    return messages;
  }
  const firstUserIndex = messages.findIndex((m) => m.role === "user");
  const head = firstUserIndex >= 0 ? [messages[firstUserIndex]!] : [];
  const tailBudget = MAX_IMPORTED_MESSAGES_PER_SESSION - head.length;
  const tail = messages.slice(-tailBudget);
  if (firstUserIndex >= 0 && firstUserIndex >= messages.length - tailBudget) {
    return tail;
  }
  return [...head, ...tail];
}

function defaultModelSelection(): ModelSelection {
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: DEFAULT_MODEL,
  };
}

function buildDelegationBrief(input: {
  readonly profileName: string;
  readonly soul: string | null;
  readonly memories: ReadonlyArray<{ readonly name: string; readonly content: string }>;
  readonly skills: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly assignedProjects: ReadonlyArray<string>;
}): string {
  const sections: string[] = [
    `# Hermes Agent Profile: ${input.profileName}`,
    "",
    "You are acting as the imported Nous Hermes agent profile below inside T3 Code.",
  ];
  if (input.assignedProjects.length > 0) {
    sections.push("", `Assigned projects: ${input.assignedProjects.join(", ")}`);
  }
  if (input.soul && input.soul.trim().length > 0) {
    sections.push("", "## Persona (SOUL.md)", "", input.soul.trim());
  }
  if (input.memories.length > 0) {
    sections.push("", "## Imported Memories");
    for (const memory of input.memories) {
      sections.push("", `### ${memory.name}`, "", truncateText(memory.content.trim(), 12_000));
    }
  }
  if (input.skills.length > 0) {
    sections.push(
      "",
      "## Imported Hermes Skills",
      "",
      ...input.skills.map((skill) => `- **${skill.name}**: \`${skill.path}\``),
    );
  }
  return sections.join("\n");
}

function buildAgentPersonaSkillMarkdown(input: {
  readonly profileName: string;
  readonly soul: string | null;
  readonly memories: ReadonlyArray<{ readonly name: string; readonly content: string }>;
  readonly skills: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly assignedProjects: ReadonlyArray<string>;
}): string {
  const slug = `hermes-${sanitizeSlug(input.profileName)}`;
  const description = `Imported Nous Hermes agent profile '${input.profileName}' (SOUL, memories, and skill links). Use when delegating work to or continuing tasks for ${input.profileName}.`;
  return [
    "---",
    `name: ${slug}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    buildDelegationBrief(input),
    "",
  ].join("\n");
}

function buildCatalogMarkdown(input: {
  readonly hermesHome: string;
  readonly importedAtIso: string;
  readonly agents: ReadonlyArray<{
    readonly profileName: string;
    readonly hasSoul: boolean;
    readonly memoryFiles: ReadonlyArray<string>;
    readonly skillNames: ReadonlyArray<string>;
    readonly assignedProjects: ReadonlyArray<string>;
    readonly agentPackDir: string;
  }>;
}): string {
  const lines: string[] = [
    "# Imported Nous Hermes Agent Chain",
    "",
    `- **Source Hermes Home:** \`${input.hermesHome}\``,
    `- **Imported At:** ${input.importedAtIso}`,
    `- **Profiles Imported:** ${input.agents.length}`,
    "",
    "Use `hermes_agent_get` with any `profileName` below to fetch its complete `delegationBrief` before spawning a subagent via `delegate_task` or `invoke_subagent`.",
    "",
    "| Profile | SOUL.md | Memories | Skills | Projects | Pack Directory |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const agent of input.agents) {
    lines.push(
      `| \`${agent.profileName}\` | ${agent.hasSoul ? "Yes" : "No"} | ${agent.memoryFiles.join(", ") || "-"} | ${agent.skillNames.length} | ${agent.assignedProjects.join(", ") || "-"} | \`${agent.agentPackDir}\` |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export class HermesImportService extends Context.Service<
  HermesImportService,
  {
    readonly discover: (
      input: HermesDiscoverInput,
    ) => Effect.Effect<HermesDiscoverResult, HermesImportError>;
    readonly importFromHermes: (
      input: HermesImportInput,
      context?: HermesImportContext,
    ) => Effect.Effect<HermesImportResult, HermesImportError>;
    readonly getAgent: (
      input: HermesAgentGetInput,
    ) => Effect.Effect<HermesAgentGetResult, HermesImportError>;
  }
>()("t3/hermes/HermesImportService") {}

export interface HermesImportDeps {
  readonly projects: Pick<
    ProjectService.ProjectService["Service"],
    "bootstrap" | "update" | "getById" | "getByWorkspaceRoot" | "snapshot"
  >;
  readonly threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">;
  readonly eventSink: Pick<EventSink.EventSinkV2["Service"], "write">;
}

export const makeWithDeps = Effect.fn("HermesImportService.makeWithDeps")(function* (
  deps: HermesImportDeps,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const { projects, threads, eventSink } = deps;
  const platform = yield* HostProcess.Platform;
  const localAppData = yield* Config.String("LOCALAPPDATA").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const hermesHomeEnv = yield* Config.String("HERMES_HOME").pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );

  const exists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false));

  const isDirectory = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((stat) => stat.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  const isFile = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((stat) => stat.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const readDirectorySafe = (target: string) =>
    fs.readDirectory(target).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));

  const withReadOnlySqlite = <A>(
    dbPath: string,
    query: (db: NodeSqlite.DatabaseSync) => A,
  ): Effect.Effect<A, HermesImportError> =>
    Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          return query(db);
        } finally {
          db.close();
        }
      },
      catch: (cause) =>
        new HermesImportError({
          operation: "read-sqlite",
          detail: `Failed to read SQLite database at ${dbPath}`,
          cause,
        }),
    });

  const candidateHomeSpecs = (): ReadonlyArray<{
    readonly path: string;
    readonly label: string;
  }> => {
    const homeDir = NodeOS.homedir();
    const specs: Array<{ readonly path: string; readonly label: string }> = [];
    const seen = new Set<string>();
    const add = (candidatePath: string | undefined, label: string) => {
      if (!candidatePath) return;
      const resolved = path.resolve(candidatePath);
      const key = normalizeProjectPathForComparison(resolved);
      if (seen.has(key)) return;
      seen.add(key);
      specs.push({ path: resolved, label });
    };

    if (Option.isSome(hermesHomeEnv) && hermesHomeEnv.value.trim().length > 0) {
      add(hermesHomeEnv.value.trim(), "HERMES_HOME");
    }
    if (platform === "win32") {
      const localBase = Option.isSome(localAppData)
        ? localAppData.value
        : path.join(homeDir, "AppData", "Local");
      add(path.join(localBase, "hermes"), "Hermes Desktop (LocalAppData)");
    } else if (platform === "darwin") {
      add(
        path.join(homeDir, "Library", "Application Support", "hermes"),
        "Hermes Desktop (Application Support)",
      );
    }
    add(path.join(homeDir, ".hermes"), "Hermes CLI (~/.hermes)");
    return specs;
  };

  const inspectHomeCandidate = Effect.fn("HermesImportService.inspectHomeCandidate")(function* (
    homePath: string,
    label: string,
    isDefault: boolean,
  ) {
    const homeExists = yield* isDirectory(homePath);
    if (!homeExists) {
      return {
        path: homePath,
        label,
        isDefault,
        exists: false,
        hasStateDb: false,
        hasProjectsDb: false,
        profileCount: 0,
        projectCount: 0,
        rootSessionCount: 0,
      } satisfies HermesHomeCandidate;
    }

    const stateDbPath = path.join(homePath, "state.db");
    const projectsDbPath = path.join(homePath, "projects.db");
    const hasStateDb = yield* isFile(stateDbPath);
    const hasProjectsDb = yield* isFile(projectsDbPath);

    const profileEntries = yield* readDirectorySafe(path.join(homePath, "profiles"));
    let profileCount = 0;
    for (const entry of profileEntries) {
      if (entry.startsWith(".")) continue;
      if (yield* isDirectory(path.join(homePath, "profiles", entry))) {
        profileCount += 1;
      }
    }

    let projectCount = 0;
    if (hasProjectsDb) {
      projectCount = yield* withReadOnlySqlite(projectsDbPath, (db) => {
        const row = db.prepare("SELECT COUNT(*) as c FROM projects").get() as
          | { readonly c?: number }
          | undefined;
        return Number(row?.c ?? 0);
      }).pipe(Effect.orElseSucceed(() => 0));
    }

    let rootSessionCount = 0;
    if (hasStateDb) {
      rootSessionCount = yield* withReadOnlySqlite(stateDbPath, (db) => {
        const row = db.prepare("SELECT COUNT(*) as c FROM sessions").get() as
          | { readonly c?: number }
          | undefined;
        return Number(row?.c ?? 0);
      }).pipe(Effect.orElseSucceed(() => 0));
    }

    return {
      path: homePath,
      label,
      isDefault,
      exists: true,
      hasStateDb,
      hasProjectsDb,
      profileCount,
      projectCount,
      rootSessionCount,
    } satisfies HermesHomeCandidate;
  });

  const resolveHomes = Effect.fn("HermesImportService.resolveHomes")(function* (
    explicitHome: string | undefined,
  ) {
    const specs = [...candidateHomeSpecs()];
    if (explicitHome) {
      const resolved = path.resolve(explicitHome);
      const key = normalizeProjectPathForComparison(resolved);
      if (!specs.some((s) => normalizeProjectPathForComparison(s.path) === key)) {
        specs.unshift({ path: resolved, label: "Explicit Hermes Home" });
      }
    }

    const candidates = yield* Effect.forEach(specs, (spec) =>
      inspectHomeCandidate(spec.path, spec.label, false),
    );

    const selected = explicitHome
      ? candidates.find(
          (c) =>
            normalizeProjectPathForComparison(c.path) ===
            normalizeProjectPathForComparison(path.resolve(explicitHome)),
        )
      : (candidates.find((c) => c.exists && (c.hasStateDb || c.profileCount > 0)) ??
        candidates.find((c) => c.exists));

    const selectedPath = selected?.exists ? selected.path : null;
    const marked = candidates.map((c) => ({
      ...c,
      isDefault: selectedPath !== null && c.path === selectedPath,
    }));
    return { selectedHome: selectedPath, homes: marked } as const;
  });

  const readHermesProjects = Effect.fn("HermesImportService.readHermesProjects")(function* (
    hermesHome: string,
  ) {
    const dbPath = path.join(hermesHome, "projects.db");
    if (!(yield* isFile(dbPath))) {
      return [] as ReadonlyArray<HermesProjectSummary>;
    }
    return yield* withReadOnlySqlite(dbPath, (db) => {
      const projectRows = db
        .prepare("SELECT id, slug, name, description, primary_path, archived FROM projects")
        .all() as unknown as ReadonlyArray<RawHermesProjectRow>;

      const folderRows = db
        .prepare("SELECT project_id, path, label, is_primary FROM project_folders")
        .all() as unknown as ReadonlyArray<RawHermesProjectFolderRow>;

      const agentRows = db
        .prepare("SELECT project_id, profile FROM project_agents")
        .all() as unknown as ReadonlyArray<RawHermesProjectAgentRow>;

      const foldersByProject = new Map<
        string,
        Array<{ path: string; label: string | null; isPrimary: boolean }>
      >();
      for (const row of folderRows) {
        const list = foldersByProject.get(row.project_id) ?? [];
        list.push({
          path: row.path,
          label: row.label,
          isPrimary: row.is_primary === 1,
        });
        foldersByProject.set(row.project_id, list);
      }

      const agentsByProject = new Map<string, string[]>();
      for (const row of agentRows) {
        const list = agentsByProject.get(row.project_id) ?? [];
        if (row.profile.trim().length > 0 && !list.includes(row.profile.trim())) {
          list.push(row.profile.trim());
        }
        agentsByProject.set(row.project_id, list);
      }

      return projectRows.map((row): HermesProjectSummary => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        primaryPath: row.primary_path,
        folders: foldersByProject.get(row.id) ?? [],
        agents: agentsByProject.get(row.id) ?? [],
        archived: row.archived === 1,
      }));
    }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<HermesProjectSummary>));
  });

  const listSkillFolders = Effect.fn("HermesImportService.listSkillFolders")(function* (
    skillsRoot: string,
  ) {
    if (!(yield* isDirectory(skillsRoot))) {
      return [] as ReadonlyArray<{ readonly name: string; readonly dirPath: string }>;
    }
    const found: Array<{ readonly name: string; readonly dirPath: string }> = [];
    const entries = yield* readDirectorySafe(skillsRoot);
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const entryPath = path.join(skillsRoot, entry);
      if (!(yield* isDirectory(entryPath))) continue;
      if (yield* isFile(path.join(entryPath, "SKILL.md"))) {
        found.push({ name: entry, dirPath: entryPath });
        continue;
      }
      // Hermes groups bundled/category skills one level deeper (e.g. skills/creative/foo/SKILL.md).
      const nested = yield* readDirectorySafe(entryPath);
      for (const child of nested) {
        if (child.startsWith(".")) continue;
        const childPath = path.join(entryPath, child);
        if ((yield* isDirectory(childPath)) && (yield* isFile(path.join(childPath, "SKILL.md")))) {
          found.push({ name: `${entry}/${child}`, dirPath: childPath });
        }
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  });

  const listMemoryFiles = Effect.fn("HermesImportService.listMemoryFiles")(function* (
    memoriesRoot: string,
  ) {
    if (!(yield* isDirectory(memoriesRoot))) {
      return [] as ReadonlyArray<string>;
    }
    const entries = yield* readDirectorySafe(memoriesRoot);
    const result: string[] = [];
    for (const entry of entries) {
      if (entry.startsWith(".") || entry.endsWith(".lock")) continue;
      if (yield* isFile(path.join(memoriesRoot, entry))) {
        result.push(entry);
      }
    }
    return result.sort();
  });

  const listProfileDirectories = Effect.fn("HermesImportService.listProfileDirectories")(function* (
    hermesHome: string,
  ) {
    const result: Array<{ readonly name: string; readonly dirPath: string }> = [
      { name: "default", dirPath: hermesHome },
    ];
    const profilesRoot = path.join(hermesHome, "profiles");
    if (yield* isDirectory(profilesRoot)) {
      const entries = (yield* readDirectorySafe(profilesRoot)).toSorted();
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        const dirPath = path.join(profilesRoot, entry);
        if (yield* isDirectory(dirPath)) {
          result.push({ name: entry, dirPath });
        }
      }
    }
    return result;
  });

  const readSessionsFromProfile = Effect.fn("HermesImportService.readSessionsFromProfile")(
    function* (profileName: string, profileDir: string, fallbackIso: IsoDateTime) {
      const dbPath = path.join(profileDir, "state.db");
      if (!(yield* isFile(dbPath))) {
        return [] as ReadonlyArray<HermesSessionSummary>;
      }
      return yield* withReadOnlySqlite(dbPath, (db) => {
        const rows = db
          .prepare(
            `SELECT id, source, parent_session_id, title, profile_name, cwd, project_id, model,
                  message_count, started_at, ended_at, last_activity_at
           FROM sessions
           ORDER BY COALESCE(last_activity_at, started_at) DESC`,
          )
          .all() as unknown as ReadonlyArray<RawHermesSessionRow>;
        return rows.map((row): HermesSessionSummary => ({
          id: row.id,
          profileName: row.profile_name?.trim() || profileName,
          source: row.source?.trim() || "local",
          parentSessionId: row.parent_session_id,
          title: row.title,
          cwd: row.cwd,
          projectId: row.project_id,
          model: row.model,
          messageCount: Math.max(0, Number(row.message_count ?? 0)),
          startedAt: unixSecondsToIso(row.started_at, fallbackIso),
          endedAt: row.ended_at ? unixSecondsToIso(row.ended_at, fallbackIso) : null,
          lastActivityAt: row.last_activity_at
            ? unixSecondsToIso(row.last_activity_at, fallbackIso)
            : null,
        }));
      }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<HermesSessionSummary>));
    },
  );

  const readMessagesForSession = Effect.fn("HermesImportService.readMessagesForSession")(function* (
    profileDir: string,
    sessionId: string,
  ) {
    const dbPath = path.join(profileDir, "state.db");
    if (!(yield* isFile(dbPath))) {
      return [] as ReadonlyArray<RawHermesMessageRow>;
    }
    return yield* withReadOnlySqlite(dbPath, (db) => {
      return db
        .prepare(
          `SELECT id, session_id, role, content, tool_calls, tool_name, timestamp,
                  reasoning, reasoning_content, active, compacted
           FROM messages
           WHERE session_id = ?
           ORDER BY COALESCE(display_order, id) ASC, id ASC`,
        )
        .all(sessionId) as unknown as ReadonlyArray<RawHermesMessageRow>;
    });
  });

  const computeHermesThreadId = Effect.fn("HermesImportService.computeHermesThreadId")(function* (
    hermesHome: string,
    profileName: string,
    sessionId: string,
  ) {
    const normalizedHome = normalizeProjectPathForComparison(hermesHome);
    const bytes = yield* digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(`hermes\n${normalizedHome}\n${profileName}\n${sessionId}`),
      )
      .pipe(Effect.orDie);
    return ThreadId.make(`thread:hermes:${Hex.encode(bytes).slice(0, 32)}`);
  });

  const computeHermesProjectId = Effect.fn("HermesImportService.computeHermesProjectId")(function* (
    workspaceRoot: string,
  ) {
    const normalized = normalizeProjectPathForComparison(workspaceRoot);
    const bytes = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(`hermes-project\n${normalized}`))
      .pipe(Effect.orDie);
    return ProjectId.make(`project:hermes:${Hex.encode(bytes).slice(0, 24)}`);
  });

  const copyDirectoryRecursive = Effect.fn("HermesImportService.copyDirectoryRecursive")(function* (
    sourceDir: string,
    destDir: string,
  ) {
    const stack: Array<{ readonly src: string; readonly dst: string }> = [
      { src: sourceDir, dst: destDir },
    ];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      yield* fs.makeDirectory(current.dst, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new HermesImportError({
              operation: "import-agents",
              detail: `Failed to create directory ${current.dst}`,
              cause,
            }),
        ),
      );
      const entries = yield* readDirectorySafe(current.src);
      for (const entry of entries) {
        if (entry.startsWith(".") || entry.endsWith(".lock")) continue;
        const srcPath = path.join(current.src, entry);
        const dstPath = path.join(current.dst, entry);
        const stat = yield* fs.stat(srcPath).pipe(Effect.orElseSucceed(() => null));
        if (!stat) continue;
        if (stat.type === "Directory") {
          stack.push({ src: srcPath, dst: dstPath });
        } else if (stat.type === "File") {
          yield* fs.copyFile(srcPath, dstPath).pipe(
            Effect.mapError(
              (cause) =>
                new HermesImportError({
                  operation: "import-agents",
                  detail: `Failed to copy ${srcPath} to ${dstPath}`,
                  cause,
                }),
            ),
          );
        }
      }
    }
  });

  const discover: HermesImportService["Service"]["discover"] = Effect.fn(
    "HermesImportService.discover",
  )(function* (input) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now) as IsoDateTime;
    const { selectedHome, homes } = yield* resolveHomes(input.hermesHome);
    if (!selectedHome) {
      return {
        selectedHome: null,
        homes,
        projects: [],
        profiles: [],
        sessions: [],
      } satisfies HermesDiscoverResult;
    }

    const hermesProjects = yield* readHermesProjects(selectedHome);
    const profileFilter = input.profiles ? new Set(input.profiles) : null;
    const includeNoise = input.includeNoiseSources === true;
    const maxSessionsPerProfile = input.maxSessionsPerProfile ?? 20;

    const projectIdsByProfile = new Map<string, string[]>();
    for (const project of hermesProjects) {
      for (const agent of project.agents) {
        const list = projectIdsByProfile.get(agent) ?? [];
        if (!list.includes(project.id)) list.push(project.id);
        projectIdsByProfile.set(agent, list);
      }
    }

    const profileDirs = yield* listProfileDirectories(selectedHome);
    const profiles: HermesProfileSummary[] = [];
    const sessions: HermesSessionSummary[] = [];

    for (const profile of profileDirs) {
      if (profileFilter && !profileFilter.has(profile.name)) continue;
      const hasSoul = yield* isFile(path.join(profile.dirPath, "SOUL.md"));
      const memoryFiles = yield* listMemoryFiles(path.join(profile.dirPath, "memories"));
      const skillFolders = yield* listSkillFolders(path.join(profile.dirPath, "skills"));
      const profileSessions = yield* readSessionsFromProfile(profile.name, profile.dirPath, nowIso);
      const importableSessions = profileSessions.filter((s) =>
        includeNoise
          ? true
          : !isNoiseHermesSession({ source: s.source, message_count: s.messageCount }),
      );
      const childSessionCount = importableSessions.filter((s) => s.parentSessionId !== null).length;
      const totalMessages = profileSessions.reduce((acc, s) => acc + s.messageCount, 0);

      profiles.push({
        name: profile.name,
        path: profile.dirPath,
        hasSoul,
        memoryFiles,
        skillNames: skillFolders.map((s) => s.name),
        sessionCount: profileSessions.length,
        importableSessionCount: importableSessions.length,
        childSessionCount,
        messageCount: totalMessages,
        projectIds: projectIdsByProfile.get(profile.name) ?? [],
      });

      sessions.push(...importableSessions.slice(0, maxSessionsPerProfile));
    }

    return {
      selectedHome,
      homes,
      projects: hermesProjects,
      profiles,
      sessions,
    } satisfies HermesDiscoverResult;
  });

  const getAgent: HermesImportService["Service"]["getAgent"] = Effect.fn(
    "HermesImportService.getAgent",
  )(function* (input) {
    const { selectedHome } = yield* resolveHomes(input.hermesHome);
    if (!selectedHome) {
      return yield* new HermesImportError({
        operation: "read-profile",
        detail: "No Nous Hermes installation directory was found.",
      });
    }
    const profileDir =
      input.profileName === "default"
        ? selectedHome
        : path.join(selectedHome, "profiles", input.profileName);

    if (!(yield* isDirectory(profileDir))) {
      return yield* new HermesImportError({
        operation: "read-profile",
        detail: `Hermes profile '${input.profileName}' does not exist at ${profileDir}.`,
      });
    }

    const soulPath = path.join(profileDir, "SOUL.md");
    const soul = (yield* isFile(soulPath))
      ? yield* fs.readFileString(soulPath).pipe(Effect.orElseSucceed(() => null))
      : null;

    const memoriesDir = path.join(profileDir, "memories");
    const memoryNames = yield* listMemoryFiles(memoriesDir);
    const memories: Array<{ readonly name: string; readonly content: string }> = [];
    for (const name of memoryNames) {
      const content = yield* fs
        .readFileString(path.join(memoriesDir, name))
        .pipe(Effect.orElseSucceed(() => ""));
      if (content.trim().length > 0) {
        memories.push({ name, content: truncateText(content, MAX_MEMORY_FILE_CHARS) });
      }
    }

    const skills =
      input.includeSkillSummaries === false
        ? []
        : (yield* listSkillFolders(path.join(profileDir, "skills"))).map((s) => ({
            name: s.name,
            path: path.join(s.dirPath, "SKILL.md"),
          }));

    const hermesProjects = yield* readHermesProjects(selectedHome);
    const assignedProjects = [
      ...new Set(
        hermesProjects
          .filter((project) => project.agents.includes(input.profileName))
          .map((project) =>
            project.primaryPath ? `${project.name} (${project.primaryPath})` : project.name,
          ),
      ),
    ];

    const delegationBrief = buildDelegationBrief({
      profileName: input.profileName,
      soul,
      memories,
      skills,
      assignedProjects,
    });

    return {
      hermesHome: selectedHome,
      profileName: input.profileName,
      soul,
      memories,
      skills,
      assignedProjects,
      delegationBrief,
    } satisfies HermesAgentGetResult;
  });

  const importFromHermes: HermesImportService["Service"]["importFromHermes"] = Effect.fn(
    "HermesImportService.importFromHermes",
  )(function* (input, context) {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now) as IsoDateTime;
    const { selectedHome } = yield* resolveHomes(input.hermesHome);
    if (!selectedHome) {
      return yield* new HermesImportError({
        operation: "discover",
        detail: "No Nous Hermes installation directory was found.",
      });
    }

    const dryRun = input.dryRun === true;
    const shouldImportProjects = input.importProjects !== false;
    const shouldImportAgents = input.importAgents !== false;
    const shouldImportConversations = input.importConversations !== false;
    const includeNoise = input.includeNoiseSources === true;
    const includeToolSummaries = input.includeToolSummaries !== false;
    const maxSessionsPerProfile = input.maxSessionsPerProfile ?? 50;
    const profileFilter = input.profiles ? new Set(input.profiles) : null;
    const sessionIdFilter = input.sessionIds ? new Set(input.sessionIds) : null;

    const hermesProjects = yield* readHermesProjects(selectedHome);

    // 1. Projects (deduplicated by normalized primary_path so Hermes duplicate project rows map cleanly).
    const projectItems: HermesImportedProjectItem[] = [];
    const hermesProjectIdToT3ProjectId = new Map<string, ProjectId>();
    const normalizedPathToT3ProjectId = new Map<string, ProjectId>();
    const workspaceRootsForSkills = new Set<string>();
    let projectsCreatedCount = 0;
    let projectsReusedCount = 0;
    let projectsSkippedCount = 0;

    if (input.targetWorkspaceRoot && (yield* isDirectory(input.targetWorkspaceRoot))) {
      workspaceRootsForSkills.add(path.resolve(input.targetWorkspaceRoot));
    }

    if (shouldImportProjects) {
      const groupedByPrimaryPath = new Map<
        string,
        {
          readonly workspaceRoot: string;
          readonly name: string;
          readonly hermesProjectIds: string[];
          readonly agents: Set<string>;
          readonly extraFolders: Map<string, ProjectTrackedFolder>;
        }
      >();

      for (const hp of hermesProjects) {
        if (hp.archived) {
          projectsSkippedCount += 1;
          continue;
        }
        const primaryPath =
          hp.primaryPath ??
          hp.folders.find((f) => f.isPrimary)?.path ??
          hp.folders[0]?.path ??
          null;
        if (!primaryPath) {
          projectsSkippedCount += 1;
          continue;
        }
        const resolvedPrimary = path.resolve(primaryPath);
        if (!(yield* isDirectory(resolvedPrimary))) {
          projectsSkippedCount += 1;
          continue;
        }
        const normKey = normalizeProjectPathForComparison(resolvedPrimary);
        let group = groupedByPrimaryPath.get(normKey);
        if (!group) {
          group = {
            workspaceRoot: resolvedPrimary,
            name: hp.name,
            hermesProjectIds: [],
            agents: new Set<string>(),
            extraFolders: new Map<string, ProjectTrackedFolder>(),
          };
          groupedByPrimaryPath.set(normKey, group);
        }
        group.hermesProjectIds.push(hp.id);
        for (const agent of hp.agents) group.agents.add(agent);
        for (const folder of hp.folders) {
          const resolvedFolder = path.resolve(folder.path);
          const folderNorm = normalizeProjectPathForComparison(resolvedFolder);
          if (folderNorm === normKey) continue;
          if (!(yield* isDirectory(resolvedFolder))) continue;
          if (!group.extraFolders.has(folderNorm)) {
            const folderName = (
              folder.label?.trim() ||
              path.basename(resolvedFolder) ||
              "Folder"
            ).slice(0, 128);
            group.extraFolders.set(folderNorm, {
              path: resolvedFolder,
              name: folderName,
            });
          }
        }
      }

      for (const [normKey, group] of groupedByPrimaryPath) {
        workspaceRootsForSkills.add(group.workspaceRoot);
        const existingOpt = yield* projects.getByWorkspaceRoot(group.workspaceRoot).pipe(
          Effect.mapError(
            (cause) =>
              new HermesImportError({
                operation: "import-projects",
                detail: `Failed to check project at ${group.workspaceRoot}`,
                cause,
              }),
          ),
        );

        let projectId: ProjectId | null = Option.isSome(existingOpt) ? existingOpt.value.id : null;
        let created = false;
        let trackedFoldersAdded = 0;

        if (!dryRun) {
          if (Option.isNone(existingOpt)) {
            const candidateProjectId = yield* computeHermesProjectId(group.workspaceRoot);
            const bootstrapped = yield* projects
              .bootstrap({
                commandId: CommandId.make(`command:hermes-import:project:${candidateProjectId}`),
                projectId: candidateProjectId,
                title: group.name,
                workspaceRoot: group.workspaceRoot,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new HermesImportError({
                      operation: "import-projects",
                      detail: `Failed to bootstrap project '${group.name}' at ${group.workspaceRoot}`,
                      cause,
                    }),
                ),
              );
            projectId = bootstrapped.project.id;
            created = bootstrapped.created;
          }

          if (projectId !== null && group.extraFolders.size > 0) {
            const currentOpt = yield* projects
              .getById(projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            const existingTrackedKeys = new Set(
              (Option.isSome(currentOpt) ? (currentOpt.value.trackedFolders ?? []) : []).map((f) =>
                normalizeProjectPathForComparison(f.path),
              ),
            );
            const toAdd = [...group.extraFolders.entries()]
              .filter(([folderKey]) => !existingTrackedKeys.has(folderKey))
              .map(([, folder]) => folder);
            if (toAdd.length > 0) {
              yield* projects
                .update({
                  commandId: CommandId.make(`command:hermes-import:folders:${projectId}`),
                  projectId,
                  trackFolders: toAdd,
                })
                .pipe(Effect.ignore);
              trackedFoldersAdded = toAdd.length;
            }
          }
        } else {
          created = Option.isNone(existingOpt);
          if (projectId === null) {
            projectId = yield* computeHermesProjectId(group.workspaceRoot);
          }
          trackedFoldersAdded = group.extraFolders.size;
        }

        if (created) projectsCreatedCount += 1;
        else projectsReusedCount += 1;

        if (projectId !== null) {
          normalizedPathToT3ProjectId.set(normKey, projectId);
          for (const hpId of group.hermesProjectIds) {
            hermesProjectIdToT3ProjectId.set(hpId, projectId);
          }
        }

        projectItems.push({
          hermesProjectIds: group.hermesProjectIds,
          name: group.name,
          projectId,
          workspaceRoot: group.workspaceRoot,
          created,
          trackedFoldersAdded,
          agents: [...group.agents].sort(),
        });
      }
    }

    // 2. Agent chain (profiles, SOUL.md, memories, skills, and global + workspace catalogs).
    const profileDirs = yield* listProfileDirectories(selectedHome);
    const selectedProfiles = profileDirs.filter((p) =>
      profileFilter ? profileFilter.has(p.name) : true,
    );

    const globalAgentsRoot = path.join(config.stateDir, "hermes-agents");
    const globalCatalogPath = path.join(globalAgentsRoot, "HERMES_AGENTS.md");
    const workspaceCatalogPaths: string[] = [];
    const agentItems: HermesImportedAgentItem[] = [];
    const catalogEntries: Array<{
      readonly profileName: string;
      readonly hasSoul: boolean;
      readonly memoryFiles: ReadonlyArray<string>;
      readonly skillNames: ReadonlyArray<string>;
      readonly assignedProjects: ReadonlyArray<string>;
      readonly agentPackDir: string;
    }> = [];

    if (shouldImportAgents) {
      if (!dryRun) {
        yield* fs.makeDirectory(globalAgentsRoot, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new HermesImportError({
                operation: "import-agents",
                detail: `Failed to create ${globalAgentsRoot}`,
                cause,
              }),
          ),
        );
      }

      for (const profile of selectedProfiles) {
        const soulPath = path.join(profile.dirPath, "SOUL.md");
        const hasSoul = yield* isFile(soulPath);
        const soulContent = hasSoul
          ? yield* fs.readFileString(soulPath).pipe(Effect.orElseSucceed(() => null))
          : null;
        const memoriesDir = path.join(profile.dirPath, "memories");
        const memoryNames = yield* listMemoryFiles(memoriesDir);
        const memories: Array<{ readonly name: string; readonly content: string }> = [];
        for (const memName of memoryNames) {
          const content = yield* fs
            .readFileString(path.join(memoriesDir, memName))
            .pipe(Effect.orElseSucceed(() => ""));
          if (content.trim().length > 0) {
            memories.push({
              name: memName,
              content: truncateText(content, MAX_MEMORY_FILE_CHARS),
            });
          }
        }
        const skillFolders = yield* listSkillFolders(path.join(profile.dirPath, "skills"));

        // Skip empty default profile if it has no SOUL, no memories, and no skills.
        if (
          profile.name === "default" &&
          !hasSoul &&
          memories.length === 0 &&
          skillFolders.length === 0
        ) {
          continue;
        }

        const assignedHermesProjects = hermesProjects.filter((hp) =>
          hp.agents.includes(profile.name),
        );
        const assignedProjectLabels = [
          ...new Set(
            assignedHermesProjects.map((hp) =>
              hp.primaryPath ? `${hp.name} (${hp.primaryPath})` : hp.name,
            ),
          ),
        ];

        const safeProfile = sanitizeSlug(profile.name);
        const agentPackDir = path.join(globalAgentsRoot, safeProfile);
        const installedSkillPaths: string[] = [];

        const skillMarkdown = buildAgentPersonaSkillMarkdown({
          profileName: profile.name,
          soul: soulContent,
          memories,
          skills: skillFolders.map((s) => ({
            name: s.name,
            path: path.join(agentPackDir, "skills", sanitizeSlug(s.name), "SKILL.md"),
          })),
          assignedProjects: assignedProjectLabels,
        });

        // Target workspaces for this specific agent: its assigned projects, plus explicit targetWorkspaceRoot.
        const agentTargetWorkspaces = new Set<string>();
        if (input.targetWorkspaceRoot && (yield* isDirectory(input.targetWorkspaceRoot))) {
          agentTargetWorkspaces.add(path.resolve(input.targetWorkspaceRoot));
        }
        for (const hp of assignedHermesProjects) {
          if (hp.primaryPath && (yield* isDirectory(hp.primaryPath))) {
            agentTargetWorkspaces.add(path.resolve(hp.primaryPath));
          }
        }
        if (agentTargetWorkspaces.size === 0 && context?.fallbackWorkspaceRoot) {
          if (yield* isDirectory(context.fallbackWorkspaceRoot)) {
            agentTargetWorkspaces.add(path.resolve(context.fallbackWorkspaceRoot));
          }
        }

        if (!dryRun) {
          yield* fs.makeDirectory(agentPackDir, { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new HermesImportError({
                  operation: "import-agents",
                  detail: `Failed to create agent pack dir ${agentPackDir}`,
                  cause,
                }),
            ),
          );
          if (soulContent !== null) {
            yield* fs
              .writeFileString(path.join(agentPackDir, "SOUL.md"), soulContent)
              .pipe(Effect.ignore);
          }
          if (memories.length > 0) {
            const destMemories = path.join(agentPackDir, "memories");
            yield* fs.makeDirectory(destMemories, { recursive: true }).pipe(Effect.ignore);
            for (const memory of memories) {
              yield* fs
                .writeFileString(path.join(destMemories, memory.name), memory.content)
                .pipe(Effect.ignore);
            }
          }
          for (const skill of skillFolders) {
            const destSkillDir = path.join(agentPackDir, "skills", sanitizeSlug(skill.name));
            yield* copyDirectoryRecursive(skill.dirPath, destSkillDir).pipe(Effect.ignore);
          }
          yield* fs
            .writeFileString(path.join(agentPackDir, "SKILL.md"), skillMarkdown)
            .pipe(Effect.ignore);

          for (const wsRoot of agentTargetWorkspaces) {
            const wsSkillDir = path.join(wsRoot, ".agents", "skills", `hermes-${safeProfile}`);
            yield* fs.makeDirectory(wsSkillDir, { recursive: true }).pipe(Effect.ignore);
            const wsSkillFile = path.join(wsSkillDir, "SKILL.md");
            yield* fs.writeFileString(wsSkillFile, skillMarkdown).pipe(Effect.ignore);
            installedSkillPaths.push(wsSkillFile);

            // Also copy non-bundled custom skills into the workspace .agents/skills/ if not already present.
            for (const skill of skillFolders) {
              const skillBase = sanitizeSlug(skill.name);
              const wsCustomSkillDir = path.join(wsRoot, ".agents", "skills", skillBase);
              if (!(yield* exists(path.join(wsCustomSkillDir, "SKILL.md")))) {
                yield* copyDirectoryRecursive(skill.dirPath, wsCustomSkillDir).pipe(Effect.ignore);
                installedSkillPaths.push(path.join(wsCustomSkillDir, "SKILL.md"));
              }
            }
          }
        } else {
          for (const wsRoot of agentTargetWorkspaces) {
            installedSkillPaths.push(
              path.join(wsRoot, ".agents", "skills", `hermes-${safeProfile}`, "SKILL.md"),
            );
          }
        }

        catalogEntries.push({
          profileName: profile.name,
          hasSoul,
          memoryFiles: memories.map((m) => m.name),
          skillNames: skillFolders.map((s) => s.name),
          assignedProjects: assignedProjectLabels,
          agentPackDir,
        });

        agentItems.push({
          profileName: profile.name,
          hasSoul,
          memoriesCopied: memories.length,
          skillsCopied: skillFolders.length,
          agentPackDir,
          installedSkillPaths,
        });
      }

      const catalogContent = buildCatalogMarkdown({
        hermesHome: selectedHome,
        importedAtIso: nowIso,
        agents: catalogEntries,
      });

      if (!dryRun) {
        yield* fs.writeFileString(globalCatalogPath, catalogContent).pipe(Effect.ignore);
      }
      for (const wsRoot of workspaceRootsForSkills) {
        const wsCatalog = path.join(wsRoot, ".agents", "HERMES_AGENTS.md");
        if (!dryRun) {
          yield* fs.makeDirectory(path.dirname(wsCatalog), { recursive: true }).pipe(Effect.ignore);
          yield* fs.writeFileString(wsCatalog, catalogContent).pipe(Effect.ignore);
        }
        workspaceCatalogPaths.push(wsCatalog);
      }
    }

    // 3. Conversations & subagent parent -> child chains.
    const conversationItems: HermesImportedConversationItem[] = [];
    let conversationsImportedCount = 0;
    let skippedExistingCount = 0;
    let skippedNoiseCount = 0;
    let parentChildLinksPreserved = 0;

    if (shouldImportConversations) {
      const modelSelection = context?.modelSelection ?? defaultModelSelection();
      const runtimeMode = context?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
      const interactionMode = context?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE;

      // Resolve fallback project ID if needed.
      let fallbackProjectId: ProjectId | null =
        input.targetProjectId ?? context?.fallbackProjectId ?? null;
      if (fallbackProjectId === null) {
        const firstProject = projectItems.find((p) => p.projectId !== null);
        if (firstProject?.projectId) {
          fallbackProjectId = firstProject.projectId;
        } else {
          const snapshot = yield* projects.snapshot.pipe(Effect.orElseSucceed(() => null));
          const active = snapshot?.projects.find((p) => p.deletedAt === null);
          fallbackProjectId = active?.id ?? null;
        }
      }

      const resolveProjectIdForSession = Effect.fn(
        "HermesImportService.resolveProjectIdForSession",
      )(function* (session: HermesSessionSummary) {
        if (session.projectId) {
          const mapped = hermesProjectIdToT3ProjectId.get(session.projectId);
          if (mapped) return mapped;
        }
        if (session.cwd) {
          const normCwd = normalizeProjectPathForComparison(path.resolve(session.cwd));
          const mapped = normalizedPathToT3ProjectId.get(normCwd);
          if (mapped) return mapped;
          const existing = yield* projects
            .getByWorkspaceRoot(path.resolve(session.cwd))
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(existing)) return existing.value.id;
        }
        // Check if the session's profile is linked to a single Hermes project.
        const profileProjectIds = new Set<ProjectId>();
        for (const hp of hermesProjects) {
          if (hp.agents.includes(session.profileName)) {
            const mapped = hermesProjectIdToT3ProjectId.get(hp.id);
            if (mapped) profileProjectIds.add(mapped);
          }
        }
        if (profileProjectIds.size === 1) {
          return [...profileProjectIds][0]!;
        }
        return fallbackProjectId;
      });

      for (const profile of selectedProfiles) {
        const allProfileSessions = yield* readSessionsFromProfile(
          profile.name,
          profile.dirPath,
          nowIso,
        );
        if (allProfileSessions.length === 0) continue;

        const sessionsById = new Map(allProfileSessions.map((s) => [s.id, s]));

        // Filter sessions; if explicit sessionIds were requested, pull in their ancestor + descendant chains.
        let candidates: HermesSessionSummary[];
        if (sessionIdFilter) {
          const wanted = new Set<string>();
          for (const s of allProfileSessions) {
            if (sessionIdFilter.has(s.id)) {
              wanted.add(s.id);
              let cursor = s.parentSessionId;
              while (cursor && !wanted.has(cursor)) {
                wanted.add(cursor);
                cursor = sessionsById.get(cursor)?.parentSessionId ?? null;
              }
            }
          }
          // Also include direct/nested children of wanted sessions.
          let expanded = true;
          while (expanded) {
            expanded = false;
            for (const s of allProfileSessions) {
              if (s.parentSessionId && wanted.has(s.parentSessionId) && !wanted.has(s.id)) {
                wanted.add(s.id);
                expanded = true;
              }
            }
          }
          candidates = allProfileSessions.filter((s) => wanted.has(s.id));
        } else {
          candidates = [];
          for (const s of allProfileSessions) {
            if (
              !includeNoise &&
              isNoiseHermesSession({ source: s.source, message_count: s.messageCount })
            ) {
              skippedNoiseCount += 1;
              continue;
            }
            candidates.push(s);
          }
          if (candidates.length > maxSessionsPerProfile) {
            // Keep the most recent roots + their children within budget.
            const keptIds = new Set(candidates.slice(0, maxSessionsPerProfile).map((s) => s.id));
            for (const s of candidates) {
              if (keptIds.has(s.id) && s.parentSessionId && sessionsById.has(s.parentSessionId)) {
                keptIds.add(s.parentSessionId);
              }
            }
            candidates = candidates.filter((s) => keptIds.has(s.id));
          }
        }

        const ordered = orderSessionsTopologically(candidates);
        const sessionIdToThread = new Map<
          string,
          {
            readonly threadId: ThreadId;
            readonly rootThreadId: ThreadId;
            readonly projectId: ProjectId;
          }
        >();

        for (const session of ordered) {
          const rawMessages = yield* readMessagesForSession(profile.dirPath, session.id).pipe(
            Effect.orElseSucceed(() => [] as ReadonlyArray<RawHermesMessageRow>),
          );
          const importedMessages = convertHermesMessages({
            rows: rawMessages,
            fallbackIso: session.startedAt,
            includeToolSummaries,
          });
          if (importedMessages.length === 0) {
            skippedNoiseCount += 1;
            continue;
          }

          const parentMapping = session.parentSessionId
            ? sessionIdToThread.get(session.parentSessionId)
            : undefined;
          const resolvedProjectId =
            parentMapping?.projectId ?? (yield* resolveProjectIdForSession(session));

          if (resolvedProjectId === null) {
            skippedNoiseCount += 1;
            continue;
          }

          const threadId = yield* computeHermesThreadId(selectedHome, profile.name, session.id);
          const rootThreadId = parentMapping?.rootThreadId ?? threadId;
          const parentThreadId = parentMapping?.threadId ?? null;

          const baseTitle =
            session.title?.trim() ||
            importedMessages
              .find((m) => m.role === "user")
              ?.text.slice(0, 72)
              .trim() ||
            `Hermes ${session.id}`;
          const title = `[Hermes:${profile.name}] ${baseTitle}`.slice(0, 140);

          const existingShell = yield* threads
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));

          if (existingShell !== null) {
            skippedExistingCount += 1;
            sessionIdToThread.set(session.id, {
              threadId,
              rootThreadId,
              projectId: existingShell.projectId,
            });
            conversationItems.push({
              hermesSessionId: session.id,
              profileName: profile.name,
              source: session.source,
              threadId,
              parentThreadId,
              projectId: existingShell.projectId,
              title: existingShell.title,
              messageCount: importedMessages.length,
              created: false,
            });
            continue;
          }

          if (!dryRun) {
            const startedAtUtc = DateTime.makeUnsafe(session.startedAt);
            const updatedAtUtc = DateTime.makeUnsafe(
              session.lastActivityAt ?? session.endedAt ?? session.startedAt,
            );
            const threadPayload: OrchestrationV2AppThread = {
              createdBy: "agent",
              creationSource: "mcp",
              id: threadId,
              projectId: resolvedProjectId,
              title,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              runtimeMode,
              interactionMode,
              branch: null,
              worktreePath: null,
              linkedPullRequest: null,
              branchPullRequest: null,
              activeProviderThreadId: null,
              historyOrigin: "v1_import",
              lineage: parentThreadId
                ? {
                    parentThreadId,
                    relationshipToParent: "subagent",
                    rootThreadId,
                  }
                : {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: threadId,
                  },
              forkedFrom: null,
              createdAt: startedAtUtc,
              updatedAt: updatedAtUtc,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              unsettledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              pinnedAt: null,
              pinOrderKey: null,
              activeOrderKey: null,
              lastVisitedAt: null,
              deletedAt: null,
            };

            const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
              {
                id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
                type: "thread.created",
                threadId,
                providerInstanceId: modelSelection.instanceId,
                occurredAt: startedAtUtc,
                payload: threadPayload,
              },
              ...importedMessages.flatMap((message, index) =>
                ImportedHistory.importedMessageEvents({
                  prefix: IMPORT_EVENT_PREFIX,
                  threadId,
                  index,
                  message,
                }),
              ),
            ];

            yield* eventSink.write({ events }).pipe(
              Effect.mapError(
                (cause) =>
                  new HermesImportError({
                    operation: "import-conversations",
                    detail: `Failed to write imported thread ${threadId} for Hermes session ${session.id}`,
                    cause,
                  }),
              ),
            );
          }

          conversationsImportedCount += 1;
          if (parentThreadId !== null) {
            parentChildLinksPreserved += 1;
          }
          sessionIdToThread.set(session.id, {
            threadId,
            rootThreadId,
            projectId: resolvedProjectId,
          });
          conversationItems.push({
            hermesSessionId: session.id,
            profileName: profile.name,
            source: session.source,
            threadId,
            parentThreadId,
            projectId: resolvedProjectId,
            title,
            messageCount: importedMessages.length,
            created: true,
          });
        }
      }
    }

    return {
      hermesHome: selectedHome,
      dryRun,
      projects: {
        createdCount: projectsCreatedCount,
        reusedCount: projectsReusedCount,
        skippedCount: projectsSkippedCount,
        items: projectItems,
      },
      agents: {
        importedCount: agentItems.length,
        globalCatalogPath,
        workspaceCatalogPaths,
        items: agentItems,
      },
      conversations: {
        importedCount: conversationsImportedCount,
        skippedExistingCount,
        skippedNoiseCount,
        parentChildLinksPreserved,
        items: conversationItems,
      },
    } satisfies HermesImportResult;
  });

  return HermesImportService.of({
    discover,
    importFromHermes,
    getAgent,
  });
});

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  return yield* makeWithDeps({ projects, threads, eventSink });
});

export const layer = Layer.effect(HermesImportService, make);
