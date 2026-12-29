import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export class HermesImportError extends Schema.TaggedError<HermesImportError>()(
  "HermesImportError",
  {
    operation: Schema.Literals([
      "discover",
      "read-sqlite",
      "read-profile",
      "import-projects",
      "import-agents",
      "import-conversations",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Hermes ${this.operation} failed: ${this.detail}`;
  }
}

export const HermesHomeCandidate = Schema.Struct({
  path: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  isDefault: Schema.Boolean,
  exists: Schema.Boolean,
  hasStateDb: Schema.Boolean,
  hasProjectsDb: Schema.Boolean,
  profileCount: NonNegativeInt,
  projectCount: NonNegativeInt,
  rootSessionCount: NonNegativeInt,
});
export type HermesHomeCandidate = typeof HermesHomeCandidate.Type;

export const HermesProjectFolder = Schema.Struct({
  path: TrimmedNonEmptyString,
  label: Schema.NullOr(Schema.String),
  isPrimary: Schema.Boolean,
});
export type HermesProjectFolder = typeof HermesProjectFolder.Type;

export const HermesProjectSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  primaryPath: Schema.NullOr(Schema.String),
  folders: Schema.Array(HermesProjectFolder),
  agents: Schema.Array(TrimmedNonEmptyString),
  archived: Schema.Boolean,
});
export type HermesProjectSummary = typeof HermesProjectSummary.Type;

export const HermesProfileSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  hasSoul: Schema.Boolean,
  memoryFiles: Schema.Array(TrimmedNonEmptyString),
  skillNames: Schema.Array(TrimmedNonEmptyString),
  sessionCount: NonNegativeInt,
  importableSessionCount: NonNegativeInt,
  childSessionCount: NonNegativeInt,
  messageCount: NonNegativeInt,
  projectIds: Schema.Array(TrimmedNonEmptyString),
});
export type HermesProfileSummary = typeof HermesProfileSummary.Type;

export const HermesSessionSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  profileName: TrimmedNonEmptyString,
  source: TrimmedNonEmptyString,
  parentSessionId: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  cwd: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  messageCount: NonNegativeInt,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  lastActivityAt: Schema.NullOr(IsoDateTime),
});
export type HermesSessionSummary = typeof HermesSessionSummary.Type;

export const HermesDiscoverInput = Schema.Struct({
  hermesHome: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Explicit Hermes home directory (e.g. C:\\Users\\name\\AppData\\Local\\hermes or ~/.hermes). Omit to auto-detect.",
    }),
  ),
  profiles: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(100)).annotate({
      description: "Optional profile names to inspect (including 'default' for root sessions).",
    }),
  ),
  includeNoiseSources: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Include background notification/stub sessions (source='push' or 0-message sessions). Default false.",
    }),
  ),
  maxSessionsPerProfile: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(200)).annotate({
      description: "Maximum sample sessions returned per profile (1-200). Default 20.",
    }),
  ),
});
export type HermesDiscoverInput = typeof HermesDiscoverInput.Type;

export const HermesDiscoverResult = Schema.Struct({
  selectedHome: Schema.NullOr(TrimmedNonEmptyString),
  homes: Schema.Array(HermesHomeCandidate),
  projects: Schema.Array(HermesProjectSummary),
  profiles: Schema.Array(HermesProfileSummary),
  sessions: Schema.Array(HermesSessionSummary),
});
export type HermesDiscoverResult = typeof HermesDiscoverResult.Type;

export const HermesImportInput = Schema.Struct({
  hermesHome: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Explicit Hermes home directory. Omit to auto-detect Hermes Desktop (%LOCALAPPDATA%\\hermes) or ~/.hermes.",
    }),
  ),
  profiles: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(100)).annotate({
      description:
        "Subset of Hermes profiles to import (e.g. ['mika', 'corvyx-lucas', 'default']). Omit to import all active profiles.",
    }),
  ),
  sessionIds: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(200)).annotate({
      description:
        "Optional explicit Hermes session IDs to import (automatically includes their parent/child chain).",
    }),
  ),
  importProjects: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Import/link Hermes projects and tracked folders from projects.db into T3 Code. Default true.",
    }),
  ),
  importAgents: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Import Hermes agent profiles (SOUL.md, memories, skills) as T3 Code agent packs and .agents/skills/ entries. Default true.",
    }),
  ),
  importConversations: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Import Hermes conversations and subagent parent->child chains as native T3 Code threads. Default true.",
    }),
  ),
  includeNoiseSources: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Include source='push' and empty stub sessions when importing conversations. Default false.",
    }),
  ),
  includeToolSummaries: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Include compact tool-call/result summaries in imported conversation history. Default true.",
    }),
  ),
  targetProjectId: Schema.optional(
    ProjectId.annotate({
      description:
        "Fallback T3 Code project ID for Hermes conversations without a matching project path.",
    }),
  ),
  targetWorkspaceRoot: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Optional workspace folder where .agents/skills/ and HERMES_AGENTS.md will also be installed.",
    }),
  ),
  maxSessionsPerProfile: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(500)).annotate({
      description: "Maximum conversations to import per profile (1-500). Default 50.",
    }),
  ),
  dryRun: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Preview what would be imported without writing any files or threads. Default false.",
    }),
  ),
});
export type HermesImportInput = typeof HermesImportInput.Type;

export const HermesImportedProjectItem = Schema.Struct({
  hermesProjectIds: Schema.Array(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  workspaceRoot: TrimmedNonEmptyString,
  created: Schema.Boolean,
  trackedFoldersAdded: NonNegativeInt,
  agents: Schema.Array(TrimmedNonEmptyString),
});
export type HermesImportedProjectItem = typeof HermesImportedProjectItem.Type;

export const HermesImportedAgentItem = Schema.Struct({
  profileName: TrimmedNonEmptyString,
  hasSoul: Schema.Boolean,
  memoriesCopied: NonNegativeInt,
  skillsCopied: NonNegativeInt,
  agentPackDir: TrimmedNonEmptyString,
  installedSkillPaths: Schema.Array(TrimmedNonEmptyString),
});
export type HermesImportedAgentItem = typeof HermesImportedAgentItem.Type;

export const HermesImportedConversationItem = Schema.Struct({
  hermesSessionId: TrimmedNonEmptyString,
  profileName: TrimmedNonEmptyString,
  source: TrimmedNonEmptyString,
  threadId: ThreadId,
  parentThreadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  title: TrimmedNonEmptyString,
  messageCount: NonNegativeInt,
  created: Schema.Boolean,
});
export type HermesImportedConversationItem = typeof HermesImportedConversationItem.Type;

export const HermesImportResult = Schema.Struct({
  hermesHome: TrimmedNonEmptyString,
  dryRun: Schema.Boolean,
  projects: Schema.Struct({
    createdCount: NonNegativeInt,
    reusedCount: NonNegativeInt,
    skippedCount: NonNegativeInt,
    items: Schema.Array(HermesImportedProjectItem),
  }),
  agents: Schema.Struct({
    importedCount: NonNegativeInt,
    globalCatalogPath: TrimmedNonEmptyString,
    workspaceCatalogPaths: Schema.Array(TrimmedNonEmptyString),
    items: Schema.Array(HermesImportedAgentItem),
  }),
  conversations: Schema.Struct({
    importedCount: NonNegativeInt,
    skippedExistingCount: NonNegativeInt,
    skippedNoiseCount: NonNegativeInt,
    parentChildLinksPreserved: NonNegativeInt,
    items: Schema.Array(HermesImportedConversationItem),
  }),
});
export type HermesImportResult = typeof HermesImportResult.Type;

export const HermesAgentGetInput = Schema.Struct({
  profileName: TrimmedNonEmptyString.annotate({
    description: "Hermes agent profile name (e.g. 'mika', 'corvyx-lucas', 'default').",
  }),
  hermesHome: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Optional Hermes home directory. Omit to auto-detect.",
    }),
  ),
  includeSkillSummaries: Schema.optional(
    Schema.Boolean.annotate({
      description: "Include skill names and paths for this agent profile. Default true.",
    }),
  ),
});
export type HermesAgentGetInput = typeof HermesAgentGetInput.Type;

export const HermesAgentGetResult = Schema.Struct({
  hermesHome: TrimmedNonEmptyString,
  profileName: TrimmedNonEmptyString,
  soul: Schema.NullOr(Schema.String),
  memories: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      content: Schema.String,
    }),
  ),
  skills: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      path: TrimmedNonEmptyString,
    }),
  ),
  assignedProjects: Schema.Array(TrimmedNonEmptyString),
  delegationBrief: Schema.String,
});
export type HermesAgentGetResult = typeof HermesAgentGetResult.Type;
