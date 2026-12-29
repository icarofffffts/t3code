import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ArtifactKind = Schema.Literals([
  "html",
  "react",
  "svg",
  "mermaid",
  "markdown",
  "code",
  "json",
  "file",
]);
export type ArtifactKind = typeof ArtifactKind.Type;

export const ArtifactOrigin = Schema.Literals(["provider-native", "local-fallback"]);
export type ArtifactOrigin = typeof ArtifactOrigin.Type;

export const ArtifactRecord = Schema.Struct({
  id: Schema.String,
  version: Schema.Int,
  threadId: Schema.optional(ThreadId),
  title: Schema.String,
  kind: ArtifactKind,
  origin: ArtifactOrigin,
  provider: Schema.optional(Schema.String),
  language: Schema.optional(Schema.String),
  mimeType: Schema.String,
  fileName: Schema.String,
  sizeBytes: Schema.Int,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  url: Schema.String,
  rawUrl: Schema.String,
  embedUrl: Schema.String,
  externalUrl: Schema.optional(Schema.String),
  markdownLink: Schema.String,
});
export type ArtifactRecord = typeof ArtifactRecord.Type;

export const ArtifactCreateInput = Schema.Struct({
  artifactId: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(64), Schema.isPattern(/^[a-zA-Z0-9_-]+$/)),
  ).annotate({
    description: "Existing artifact ID to publish a new version of. Omit to create a new artifact.",
  }),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(160)).annotate({
    description: "Human-readable artifact title shown on the artifact page and link card.",
  }),
  kind: ArtifactKind.annotate({
    description:
      "Artifact type: html, react, svg, mermaid, markdown, code, json, or file. Any AI without native artifacts can publish local artifacts here.",
  }),
  content: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000_000))).annotate({
    description: "Inline artifact content (HTML, JSX/TSX, SVG, Mermaid, Markdown, code, JSON).",
  }),
  sourcePath: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))).annotate({
    description: "Absolute local file path to package as an artifact (full-access threads only).",
  }),
  language: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))).annotate({
    description: "Optional syntax language for code artifacts (e.g. ts, py, css).",
  }),
  fileName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).annotate({
    description: "Optional download filename override.",
  }),
  origin: Schema.optional(ArtifactOrigin).annotate({
    description:
      "Set 'provider-native' when mirroring a provider-native artifact (e.g. Claude), or omit for automatic 'local-fallback'.",
  }),
  provider: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).annotate({
    description:
      "Optional AI provider name that produced the artifact (e.g. claude, codex, antigravity).",
  }),
  publishToSite: Schema.optional(Schema.Boolean).annotate({
    description:
      "Automatically push the artifact to the configured external site webhook (T3CODE_ARTIFACT_PUBLISH_URL). Default true when configured.",
  }),
});
export type ArtifactCreateInput = typeof ArtifactCreateInput.Type;

export const ArtifactListInput = Schema.Struct({
  threadOnly: Schema.optional(Schema.Boolean).annotate({
    description: "Limit results to artifacts created in the current thread. Default true.",
  }),
  kind: Schema.optional(ArtifactKind),
  limit: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
  ).annotate({
    description: "Maximum artifacts to return (1-100). Default 30.",
  }),
});
export type ArtifactListInput = typeof ArtifactListInput.Type;

export const ArtifactListResult = Schema.Struct({
  artifacts: Schema.Array(ArtifactRecord),
  sitePublishConfigured: Schema.Boolean,
});
export type ArtifactListResult = typeof ArtifactListResult.Type;

export const ArtifactGetInput = Schema.Struct({
  artifactId: TrimmedNonEmptyString.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[a-zA-Z0-9_-]+$/),
  ),
  includeContent: Schema.optional(Schema.Boolean).annotate({
    description: "Include text content (up to 64 KB) in the response. Default false.",
  }),
});
export type ArtifactGetInput = typeof ArtifactGetInput.Type;

export const ArtifactGetResult = Schema.Struct({
  artifact: ArtifactRecord,
  content: Schema.optional(Schema.String),
  contentTruncated: Schema.optional(Schema.Boolean),
});
export type ArtifactGetResult = typeof ArtifactGetResult.Type;

export const ArtifactDeleteInput = Schema.Struct({
  artifactId: TrimmedNonEmptyString.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[a-zA-Z0-9_-]+$/),
  ),
});
export type ArtifactDeleteInput = typeof ArtifactDeleteInput.Type;

export const ArtifactDeleteResult = Schema.Struct({
  artifactId: Schema.String,
  deleted: Schema.Boolean,
});
export type ArtifactDeleteResult = typeof ArtifactDeleteResult.Type;

export class ArtifactValidationError extends Schema.TaggedError<ArtifactValidationError>()(
  "ArtifactValidationError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Invalid artifact request: ${this.reason}`;
  }
}

export class ArtifactNotFoundError extends Schema.TaggedError<ArtifactNotFoundError>()(
  "ArtifactNotFoundError",
  { artifactId: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Artifact "${this.artifactId}" was not found.`;
  }
}

export class ArtifactAccessDeniedError extends Schema.TaggedError<ArtifactAccessDeniedError>()(
  "ArtifactAccessDeniedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ArtifactStorageError extends Schema.TaggedError<ArtifactStorageError>()(
  "ArtifactStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Artifact storage ${this.operation} failed.`;
  }
}

export const ArtifactError = Schema.Union([
  ArtifactValidationError,
  ArtifactNotFoundError,
  ArtifactAccessDeniedError,
  ArtifactStorageError,
]);
export type ArtifactError = typeof ArtifactError.Type;
