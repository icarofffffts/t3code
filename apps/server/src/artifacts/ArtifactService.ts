import {
  ArtifactAccessDeniedError,
  ArtifactKind,
  ArtifactNotFoundError,
  ArtifactOrigin,
  ArtifactStorageError,
  ArtifactValidationError,
  type ArtifactCreateInput,
  type ArtifactDeleteInput,
  type ArtifactDeleteResult,
  type ArtifactError,
  type ArtifactGetInput,
  type ArtifactGetResult,
  type ArtifactListInput,
  type ArtifactListResult,
  type ArtifactRecord,
} from "@t3tools/contracts/artifacts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerConfig from "../config.ts";
import {
  ARTIFACT_MAX_BYTES,
  artifactDefaultsForKind,
  renderArtifactViewerPage,
  renderEmbedDocument,
  sanitizeFileName,
} from "./ArtifactRenderer.ts";

const MAX_INLINE_GET_BYTES = 64 * 1024;
const PUBLISH_TIMEOUT = Duration.seconds(10);

const StoredArtifactMeta = Schema.Struct({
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
  shareToken: Schema.String,
  externalUrl: Schema.optional(Schema.String),
});
type StoredArtifactMeta = typeof StoredArtifactMeta.Type;

const decodeStoredMeta = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredArtifactMeta));
const encodeStoredMeta = Schema.encodeEffect(Schema.fromJsonString(StoredArtifactMeta));

const PublishResponseSchema = Schema.Struct({
  url: Schema.optional(Schema.String),
  externalUrl: Schema.optional(Schema.String),
});
const decodePublishResponse = Schema.decodeUnknownOption(PublishResponseSchema);

const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

const formatUrlSafeToken = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

export const buildArtifactOrigin = (
  env: NodeJS.ProcessEnv,
  config: Pick<ServerConfig.ServerConfig["Service"], "host" | "port">,
): string => {
  const configured = env.T3CODE_ARTIFACT_PUBLIC_ORIGIN?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  const host = config.host && config.host !== "0.0.0.0" ? config.host : "127.0.0.1";
  const port = config.port > 0 ? config.port : ServerConfig.DEFAULT_PORT;
  return `http://${host}:${port}`;
};

export interface ArtifactServiceContract {
  readonly create: (
    input: ArtifactCreateInput & {
      readonly threadId?: ThreadId | undefined;
      readonly allowSourcePath: boolean;
    },
  ) => Effect.Effect<ArtifactRecord, ArtifactError>;
  readonly list: (
    input: ArtifactListInput & { readonly threadId?: ThreadId | undefined },
  ) => Effect.Effect<ArtifactListResult, ArtifactError>;
  readonly get: (input: ArtifactGetInput) => Effect.Effect<ArtifactGetResult, ArtifactError>;
  readonly remove: (
    input: ArtifactDeleteInput,
  ) => Effect.Effect<ArtifactDeleteResult, ArtifactError>;
  readonly readForHttp: (
    artifactId: string,
    token: string | null,
  ) => Effect.Effect<
    {
      readonly record: ArtifactRecord;
      readonly bytes: Uint8Array;
      readonly viewerHtml: string;
      readonly embedHtml: string;
    },
    ArtifactError
  >;
}

export class ArtifactService extends Context.Service<ArtifactService, ArtifactServiceContract>()(
  "t3/artifacts/ArtifactService",
) {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const env = yield* HostProcess.Environment;

  const artifactsRoot = pathApi.join(config.stateDir, "artifacts");
  const baseOrigin = buildArtifactOrigin(env, config);
  const publishWebhookUrl = env.T3CODE_ARTIFACT_PUBLISH_URL?.trim();
  const publishWebhookToken = env.T3CODE_ARTIFACT_PUBLISH_TOKEN?.trim();

  const toRecord = (meta: StoredArtifactMeta): ArtifactRecord => {
    const tokenQuery = `t=${encodeURIComponent(meta.shareToken)}`;
    const url = `${baseOrigin}/artifacts/${encodeURIComponent(meta.id)}?${tokenQuery}`;
    const rawUrl = `${baseOrigin}/artifacts/${encodeURIComponent(meta.id)}/raw?${tokenQuery}`;
    const embedUrl = `${baseOrigin}/artifacts/${encodeURIComponent(meta.id)}/embed?${tokenQuery}`;
    const primaryLink = meta.externalUrl ?? url;
    return {
      id: meta.id,
      version: meta.version,
      ...(meta.threadId === undefined ? {} : { threadId: meta.threadId }),
      title: meta.title,
      kind: meta.kind,
      origin: meta.origin,
      ...(meta.provider === undefined ? {} : { provider: meta.provider }),
      ...(meta.language === undefined ? {} : { language: meta.language }),
      mimeType: meta.mimeType,
      fileName: meta.fileName,
      sizeBytes: meta.sizeBytes,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      url,
      rawUrl,
      embedUrl,
      ...(meta.externalUrl === undefined ? {} : { externalUrl: meta.externalUrl }),
      markdownLink: `[${meta.title}](${primaryLink})`,
    };
  };

  const metaPathOf = (artifactId: string) => pathApi.join(artifactsRoot, artifactId, "meta.json");
  const payloadPathOf = (artifactId: string, version: number, fileName: string) =>
    pathApi.join(artifactsRoot, artifactId, `v${version}`, fileName);

  const loadMeta = Effect.fnUntraced(function* (artifactId: string) {
    const raw = yield* fs
      .readFileString(metaPathOf(artifactId))
      .pipe(Effect.mapError((cause) => new ArtifactNotFoundError({ artifactId, cause })));
    return yield* decodeStoredMeta(raw).pipe(
      Effect.mapError((cause) => new ArtifactStorageError({ operation: "readMeta", cause })),
    );
  });

  const publishExternally = Effect.fnUntraced(function* (
    record: ArtifactRecord,
    bytes: Uint8Array,
    shouldPublish: boolean,
  ) {
    if (!shouldPublish || !publishWebhookUrl || !/^https?:\/\//i.test(publishWebhookUrl)) {
      return undefined;
    }
    const isBinary = record.kind === "file";
    const body = {
      id: record.id,
      version: record.version,
      title: record.title,
      kind: record.kind,
      origin: record.origin,
      provider: record.provider,
      mimeType: record.mimeType,
      fileName: record.fileName,
      localUrl: record.url,
      rawUrl: record.rawUrl,
      embedUrl: record.embedUrl,
      encoding: isBinary ? "base64" : "utf8",
      content: isBinary
        ? Buffer.from(bytes).toString("base64")
        : Buffer.from(bytes).toString("utf8"),
    };
    let req = HttpClientRequest.post(publishWebhookUrl).pipe(
      HttpClientRequest.setHeader("content-type", "application/json"),
      HttpClientRequest.bodyJsonUnsafe(body),
    );
    if (publishWebhookToken) {
      req = HttpClientRequest.setHeader(req, "authorization", `Bearer ${publishWebhookToken}`);
    }
    return yield* http.execute(req).pipe(
      Effect.timeout(PUBLISH_TIMEOUT),
      Effect.flatMap((res) =>
        res.status >= 200 && res.status < 300 ? res.json : Effect.undefined,
      ),
      Effect.map((json) => {
        const parsed = decodePublishResponse(json);
        if (parsed._tag === "None") return undefined;
        const candidate = parsed.value.externalUrl ?? parsed.value.url;
        return candidate && /^https?:\/\//i.test(candidate) ? candidate : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    );
  });

  const create: ArtifactServiceContract["create"] = Effect.fn("ArtifactService.create")(
    function* (input) {
      const hasContent = input.content !== undefined;
      const hasSource = input.sourcePath !== undefined;
      if (hasContent === hasSource) {
        return yield* new ArtifactValidationError({
          reason: "Provide exactly one of content or sourcePath.",
        });
      }
      if (hasSource && !input.allowSourcePath) {
        return yield* new ArtifactAccessDeniedError({
          reason:
            "Only full-access threads may package a local file via sourcePath; pass inline content instead.",
        });
      }

      const bytes = hasContent
        ? new Uint8Array(Buffer.from(input.content!, "utf8"))
        : yield* fs
            .readFile(input.sourcePath!)
            .pipe(
              Effect.mapError(
                (cause) => new ArtifactStorageError({ operation: "readSource", cause }),
              ),
            );

      if (bytes.byteLength === 0) {
        return yield* new ArtifactValidationError({ reason: "Artifact content cannot be empty." });
      }
      if (bytes.byteLength > ARTIFACT_MAX_BYTES) {
        return yield* new ArtifactValidationError({
          reason: `Artifact exceeds the ${Math.round(ARTIFACT_MAX_BYTES / (1024 * 1024))} MiB size limit.`,
        });
      }

      const existing = input.artifactId
        ? yield* loadMeta(input.artifactId).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const id =
        existing?.id ??
        input.artifactId ??
        `art_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 12)}`;
      const shareToken = existing?.shareToken ?? formatUrlSafeToken(yield* random.randomBytes(24));
      const version = existing ? existing.version + 1 : 1;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const defaults = artifactDefaultsForKind(input.kind, input.language);
      const sourceBaseName = input.sourcePath ? pathApi.basename(input.sourcePath) : undefined;
      const fileName = sanitizeFileName(
        input.fileName ?? sourceBaseName ?? input.title,
        defaults.extension,
      );

      const versionDir = pathApi.join(artifactsRoot, id, `v${version}`);
      yield* fs
        .makeDirectory(versionDir, { recursive: true })
        .pipe(Effect.mapError((cause) => new ArtifactStorageError({ operation: "mkdir", cause })));
      yield* fs
        .writeFile(payloadPathOf(id, version, fileName), bytes)
        .pipe(
          Effect.mapError(
            (cause) => new ArtifactStorageError({ operation: "writePayload", cause }),
          ),
        );

      const baseMeta: StoredArtifactMeta = {
        id,
        version,
        ...((existing?.threadId ?? input.threadId)
          ? { threadId: existing?.threadId ?? input.threadId! }
          : {}),
        title: input.title,
        kind: input.kind,
        origin: input.origin ?? "local-fallback",
        ...(input.provider === undefined ? {} : { provider: input.provider }),
        ...(input.language === undefined ? {} : { language: input.language }),
        mimeType: defaults.mimeType,
        fileName,
        sizeBytes: bytes.byteLength,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
        shareToken,
      };

      const externalUrl = yield* publishExternally(
        toRecord(baseMeta),
        bytes,
        input.publishToSite !== false,
      );
      const finalMeta: StoredArtifactMeta = {
        ...baseMeta,
        ...(externalUrl === undefined ? {} : { externalUrl }),
      };

      const encodedMeta = yield* encodeStoredMeta(finalMeta).pipe(
        Effect.mapError((cause) => new ArtifactStorageError({ operation: "encodeMeta", cause })),
      );
      yield* fs
        .writeFileString(metaPathOf(id), encodedMeta)
        .pipe(
          Effect.mapError((cause) => new ArtifactStorageError({ operation: "writeMeta", cause })),
        );

      return toRecord(finalMeta);
    },
  );

  const list: ArtifactServiceContract["list"] = Effect.fn("ArtifactService.list")(
    function* (input) {
      const entries = yield* fs
        .readDirectory(artifactsRoot)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      const records: Array<ArtifactRecord> = [];
      for (const entry of entries) {
        const meta = yield* loadMeta(entry).pipe(Effect.orElseSucceed(() => undefined));
        if (!meta) continue;
        if (input.threadOnly !== false && input.threadId && meta.threadId !== input.threadId) {
          continue;
        }
        if (input.kind && meta.kind !== input.kind) continue;
        records.push(toRecord(meta));
      }
      records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const limit = input.limit ?? 30;
      return {
        artifacts: records.slice(0, limit),
        sitePublishConfigured: Boolean(publishWebhookUrl),
      };
    },
  );

  const get: ArtifactServiceContract["get"] = Effect.fn("ArtifactService.get")(function* (input) {
    const meta = yield* loadMeta(input.artifactId);
    const record = toRecord(meta);
    if (input.includeContent !== true) return { artifact: record };
    const bytes = yield* fs
      .readFile(payloadPathOf(meta.id, meta.version, meta.fileName))
      .pipe(
        Effect.mapError((cause) => new ArtifactStorageError({ operation: "readPayload", cause })),
      );
    if (meta.kind === "file") {
      return { artifact: record, contentTruncated: true };
    }
    const truncated = bytes.byteLength > MAX_INLINE_GET_BYTES;
    const slice = truncated ? bytes.subarray(0, MAX_INLINE_GET_BYTES) : bytes;
    return {
      artifact: record,
      content: Buffer.from(slice).toString("utf8"),
      contentTruncated: truncated,
    };
  });

  const remove: ArtifactServiceContract["remove"] = Effect.fn("ArtifactService.remove")(
    function* (input) {
      yield* loadMeta(input.artifactId);
      yield* fs
        .remove(pathApi.join(artifactsRoot, input.artifactId), { recursive: true })
        .pipe(Effect.mapError((cause) => new ArtifactStorageError({ operation: "delete", cause })));
      return { artifactId: input.artifactId, deleted: true };
    },
  );

  const readForHttp: ArtifactServiceContract["readForHttp"] = Effect.fn(
    "ArtifactService.readForHttp",
  )(function* (artifactId, token) {
    const meta = yield* loadMeta(artifactId);
    if (!token || !constantTimeEqual(token, meta.shareToken)) {
      return yield* new ArtifactAccessDeniedError({
        reason: "Missing or invalid artifact share token.",
      });
    }
    const bytes = yield* fs
      .readFile(payloadPathOf(meta.id, meta.version, meta.fileName))
      .pipe(
        Effect.mapError((cause) => new ArtifactStorageError({ operation: "readPayload", cause })),
      );
    const record = toRecord(meta);
    const textContent = meta.kind === "file" ? undefined : Buffer.from(bytes).toString("utf8");
    const viewerHtml = renderArtifactViewerPage(record, textContent);
    const embedHtml = renderEmbedDocument(meta.kind, textContent ?? "Binary artifact.", meta.title);
    return { record, bytes, viewerHtml, embedHtml };
  });

  return ArtifactService.of({
    create,
    list,
    get,
    remove,
    readForHttp,
  });
});

export const layer = Layer.effect(ArtifactService, make);
