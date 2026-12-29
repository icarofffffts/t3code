import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ArtifactService from "./ArtifactService.ts";

const NO_STORE = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

const EMBED_CSP = "sandbox allow-scripts allow-forms allow-downloads";
const RAW_CSP = "default-src 'none'; sandbox";

const readQueryParam = (url: string, key: string): string | null =>
  new URLSearchParams(url.split("?", 2)[1] ?? "").get(key);

const mapArtifactHttpError = (error: { readonly _tag: string; readonly message: string }) => {
  const status =
    error._tag === "ArtifactNotFoundError"
      ? 404
      : error._tag === "ArtifactAccessDeniedError"
        ? 403
        : 500;
  return HttpServerResponse.json(
    { error: error._tag, message: error.message },
    { status, headers: NO_STORE },
  );
};

const routeViewer = HttpRouter.add(
  "GET",
  "/artifacts/:id",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const id = params.id ?? "";
    const token = readQueryParam(request.url, "t");
    const service = yield* ArtifactService.ArtifactService;
    return yield* service.readForHttp(id, token).pipe(
      Effect.map(({ viewerHtml }) =>
        HttpServerResponse.text(viewerHtml, {
          status: 200,
          contentType: "text/html; charset=utf-8",
          headers: NO_STORE,
        }),
      ),
      Effect.catch(mapArtifactHttpError),
    );
  }),
);

const routeEmbed = HttpRouter.add(
  "GET",
  "/artifacts/:id/embed",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const id = params.id ?? "";
    const token = readQueryParam(request.url, "t");
    const service = yield* ArtifactService.ArtifactService;
    return yield* service.readForHttp(id, token).pipe(
      Effect.map(({ embedHtml }) =>
        HttpServerResponse.text(embedHtml, {
          status: 200,
          contentType: "text/html; charset=utf-8",
          headers: {
            ...NO_STORE,
            "content-security-policy": EMBED_CSP,
          },
        }),
      ),
      Effect.catch(mapArtifactHttpError),
    );
  }),
);

const routeRaw = HttpRouter.add(
  "GET",
  "/artifacts/:id/raw",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const id = params.id ?? "";
    const token = readQueryParam(request.url, "t");
    const download = readQueryParam(request.url, "download") === "1";
    const service = yield* ArtifactService.ArtifactService;
    return yield* service.readForHttp(id, token).pipe(
      Effect.map(({ record, bytes }) =>
        HttpServerResponse.uint8Array(bytes, {
          status: 200,
          contentType: record.mimeType,
          headers: {
            ...NO_STORE,
            "content-security-policy": RAW_CSP,
            "content-disposition": `${download ? "attachment" : "inline"}; filename="${record.fileName.replaceAll('"', "")}"`,
          },
        }),
      ),
      Effect.catch(mapArtifactHttpError),
    );
  }),
);

const routeMeta = HttpRouter.add(
  "GET",
  "/artifacts/:id/meta",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const id = params.id ?? "";
    const token = readQueryParam(request.url, "t");
    const service = yield* ArtifactService.ArtifactService;
    return yield* service.readForHttp(id, token).pipe(
      Effect.map(({ record }) =>
        HttpServerResponse.jsonUnsafe(record, { status: 200, headers: NO_STORE }),
      ),
      Effect.catch(mapArtifactHttpError),
    );
  }),
);

export const layer = Layer.mergeAll(routeViewer, routeEmbed, routeRaw, routeMeta);
