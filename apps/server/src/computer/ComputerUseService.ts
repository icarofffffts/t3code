// oxlint-disable effecttsgo/node-builtin-import -- Manages the persistent warm Windows PowerShell worker child process over stdio.
import {
  ComputerUseBlockedError,
  ComputerUseDriverError,
  ComputerUseElementNotFoundError,
  ComputerUsePausedError,
  ComputerUseUnsupportedPlatformError,
  ComputerUseWindowNotFoundError,
  type ComputerActInput,
  type ComputerActResult,
  type ComputerActStepResult,
  type ComputerCoordinateTransform,
  type ComputerOcrLine,
  type ComputerSafetyInput,
  type ComputerSafetyStatus,
  type ComputerScreenshotInput,
  type ComputerScreenshotResult,
  type ComputerTreeInput,
  type ComputerTreeResult,
  type ComputerUiElement,
  type ComputerUseError,
  type ComputerWindowInfo,
  type ComputerWindowsInput,
  type ComputerWindowsResult,
} from "@t3tools/contracts/computerUse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import {
  checkElementAccess,
  defaultSafetyPolicy,
  isDangerousHotkey,
  isWindowBlocked,
  redactSensitiveElements,
  toScreenPoint,
  type ComputerSafetyPolicy,
} from "./ComputerUseSafety.ts";
import { WINDOWS_COMPUTER_WORKER_SCRIPT } from "./windowsWorkerScript.ts";

const WORKER_READY_TIMEOUT_MS = 20_000;
const WORKER_REQUEST_TIMEOUT_MS = 25_000;

interface RawWindowRow {
  readonly hwnd: string;
  readonly title: string;
  readonly processName: string;
  readonly processId: number;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
}

interface WorkerResponse {
  readonly id?: string;
  readonly ok?: boolean;
  readonly ready?: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export interface ComputerUseDriver {
  readonly call: <A>(op: string, params: Record<string, unknown>) => Promise<A>;
  readonly dispose: () => void;
}

class WarmWindowsWorker implements ComputerUseDriver {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  private scriptPath: string | undefined;
  private readyPromise: Promise<void> | undefined;
  private seq = 0;
  private readonly pending = new Map<
    string,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (reason: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  private ensureStarted(): Promise<void> {
    if (this.child && !this.child.killed && this.readyPromise) return this.readyPromise;
    // Windows CreateProcess caps argv at 32K chars; run via a temp .ps1 file instead of -EncodedCommand.
    const scriptPath = NodePath.join(
      NodeOS.tmpdir(),
      `t3-computer-worker-${process.pid}-${++this.seq}.ps1`,
    );
    NodeFS.writeFileSync(scriptPath, WINDOWS_COMPUTER_WORKER_SCRIPT, "utf8");
    this.scriptPath = scriptPath;
    const child = NodeChildProcess.spawn(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    this.child = child;
    const rl = NodeReadline.createInterface({ input: child.stdout });
    const stderrChunks: Array<string> = [];
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(chunk.toString("utf8"));
    });

    const ready = Promise.withResolvers<void>();
    // oxlint-disable-next-line effecttsgo/global-timers -- Native child-process startup guard outside Effect runtime.
    const readyTimer = setTimeout(() => {
      ready.reject(
        new Error(
          `Windows Computer Use worker did not become ready within ${WORKER_READY_TIMEOUT_MS}ms. ${stderrChunks.join("").slice(0, 400)}`,
        ),
      );
      this.dispose();
    }, WORKER_READY_TIMEOUT_MS);

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let parsed: WorkerResponse;
      try {
        parsed = JSON.parse(trimmed) as WorkerResponse;
      } catch {
        return;
      }
      if (parsed.ready === true) {
        clearTimeout(readyTimer);
        ready.resolve();
        return;
      }
      if (!parsed.id) return;
      const entry = this.pending.get(parsed.id);
      if (!entry) return;
      this.pending.delete(parsed.id);
      clearTimeout(entry.timer);
      if (parsed.ok) entry.resolve(parsed.result);
      else entry.reject(new Error(parsed.error ?? "Worker command failed."));
    });

    child.once("exit", (code) => {
      clearTimeout(readyTimer);
      if (this.child === child) {
        this.child = undefined;
        this.readyPromise = undefined;
      }
      const err = new Error(
        `Windows Computer Use worker exited (code ${String(code)}). ${stderrChunks.join("").slice(0, 400)}`,
      );
      ready.reject(err);
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(err);
      }
    });

    this.readyPromise = ready.promise;
    return this.readyPromise;
  }

  async call<A>(op: string, params: Record<string, unknown>): Promise<A> {
    await this.ensureStarted();
    const child = this.child;
    if (!child || child.killed) {
      throw new Error("Windows Computer Use worker is not running.");
    }
    const id = `cu-${++this.seq}`;
    const payload = JSON.stringify({ id, op, params });
    return await new Promise<A>((resolve, reject) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- Per-command stdio IPC deadline outside Effect runtime.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Computer Use worker timed out on "${op}".`));
      }, WORKER_REQUEST_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      child.stdin.write(`${payload}\n`, "utf8");
    });
  }

  dispose(): void {
    const child = this.child;
    const scriptPath = this.scriptPath;
    this.child = undefined;
    this.scriptPath = undefined;
    this.readyPromise = undefined;
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error("Computer Use worker disposed."));
    }
    if (child && !child.killed) {
      child.stdin.end();
      child.kill();
    }
    if (scriptPath) {
      try {
        NodeFS.unlinkSync(scriptPath);
      } catch {
        // Best-effort cleanup of temp worker script.
      }
    }
  }
}

export interface ComputerUseServiceShape {
  readonly safety: (input: ComputerSafetyInput) => Effect.Effect<ComputerSafetyStatus>;
  readonly windows: (
    input: ComputerWindowsInput,
  ) => Effect.Effect<ComputerWindowsResult, ComputerUseError>;
  readonly tree: (input: ComputerTreeInput) => Effect.Effect<ComputerTreeResult, ComputerUseError>;
  readonly screenshot: (
    input: ComputerScreenshotInput,
  ) => Effect.Effect<ComputerScreenshotResult, ComputerUseError>;
  readonly act: (input: ComputerActInput) => Effect.Effect<ComputerActResult, ComputerUseError>;
}

export class ComputerUseService extends Context.Service<
  ComputerUseService,
  ComputerUseServiceShape
>()("t3/computer/ComputerUseService") {}

const annotateWindows = (
  rows: ReadonlyArray<RawWindowRow>,
  policy: ComputerSafetyPolicy,
): ReadonlyArray<ComputerWindowInfo> =>
  rows.map((row) => ({
    ...row,
    blocked: isWindowBlocked(row, policy).blocked,
  }));

const matchWindow = (
  windows: ReadonlyArray<ComputerWindowInfo>,
  query: {
    readonly hwnd?: string | undefined;
    readonly titleIncludes?: string | undefined;
    readonly processName?: string | undefined;
  },
): ComputerWindowInfo | undefined => {
  if (query.hwnd) return windows.find((w) => w.hwnd === query.hwnd);
  if (query.titleIncludes) {
    const needle = query.titleIncludes.toLowerCase();
    return windows.find((w) => w.title.toLowerCase().includes(needle));
  }
  if (query.processName) {
    const needle = query.processName.toLowerCase().replace(/\.exe$/i, "");
    return windows.find((w) => w.processName.toLowerCase().replace(/\.exe$/i, "") === needle);
  }
  return windows.find((w) => w.isForeground) ?? windows[0];
};

export const makeWithDriver = Effect.fn("ComputerUseService.make")(function* (
  createDriver: () => ComputerUseDriver,
) {
  const platform = yield* HostProcess.Platform;
  const policyRef = yield* Ref.make<ComputerSafetyPolicy>(defaultSafetyPolicy());
  const lastTransformRef = yield* Ref.make<ComputerCoordinateTransform | undefined>(undefined);
  const lastElementsRef = yield* Ref.make<ReadonlyArray<ComputerUiElement>>([]);
  const driver = createDriver();

  yield* Effect.addFinalizer(() => Effect.sync(() => driver.dispose()));

  const requireWindows = Effect.fnUntraced(function* () {
    if (platform !== "win32") {
      return yield* new ComputerUseUnsupportedPlatformError({ platform });
    }
  });

  const invokeDriver = Effect.fnUntraced(function* <A>(
    operation: string,
    params: Record<string, unknown>,
  ) {
    yield* requireWindows();
    return yield* Effect.tryPromise({
      try: () => driver.call<A>(operation, params),
      catch: (cause) =>
        new ComputerUseDriverError({
          operation,
          reason: cause instanceof Error ? cause.message : "Unexpected worker error.",
          cause,
        }),
    });
  });

  const safety: ComputerUseServiceShape["safety"] = Effect.fn("ComputerUseService.safety")(
    function* (input) {
      const next = yield* Ref.updateAndGet(policyRef, (current) => {
        switch (input.action) {
          case "status":
            return current;
          case "pause":
            return { ...current, paused: true };
          case "resume":
            return { ...current, paused: false };
          case "updatePolicy": {
            const blockedProcesses = input.extraBlockedProcesses
              ? [...new Set([...current.blockedProcesses, ...input.extraBlockedProcesses])]
              : current.blockedProcesses;
            const blockedTitlePatterns = input.extraBlockedTitlePatterns
              ? [...new Set([...current.blockedTitlePatterns, ...input.extraBlockedTitlePatterns])]
              : current.blockedTitlePatterns;
            return {
              ...current,
              blockedProcesses,
              blockedTitlePatterns,
              ...(input.blockPasswordFields === undefined
                ? {}
                : { blockPasswordFields: input.blockPasswordFields }),
            };
          }
        }
      });
      return {
        platform,
        supported: platform === "win32",
        paused: next.paused,
        blockPasswordFields: next.blockPasswordFields,
        blockedProcesses: [...next.blockedProcesses],
        blockedTitlePatterns: [...next.blockedTitlePatterns],
      };
    },
  );

  const listAnnotatedWindows = Effect.fnUntraced(function* () {
    const policy = yield* Ref.get(policyRef);
    const raw = yield* invokeDriver<{ readonly windows: ReadonlyArray<RawWindowRow> }>(
      "listWindows",
      {},
    );
    const all = annotateWindows(raw.windows ?? [], policy);
    const activeWindow = all.find((w) => w.isForeground);
    return { windows: all, activeWindow, policy };
  });

  const windows: ComputerUseServiceShape["windows"] = Effect.fn("ComputerUseService.windows")(
    function* (input) {
      const { windows: current, activeWindow, policy } = yield* listAnnotatedWindows();
      if (input.action === "list") {
        return {
          windows: current,
          ...(activeWindow === undefined ? {} : { activeWindow }),
        };
      }
      if (policy.paused) return yield* new ComputerUsePausedError({});
      const target = matchWindow(current, input);
      if (!target) {
        return yield* new ComputerUseWindowNotFoundError({
          query: input.hwnd ?? input.titleIncludes ?? input.processName ?? "foreground",
        });
      }
      const blocked = isWindowBlocked(target, policy);
      if (blocked.blocked) {
        return yield* new ComputerUseBlockedError({
          target: target.title || target.processName,
          reason: blocked.reason ?? "Window is protected by safety policy.",
        });
      }
      const updatedRaw = yield* invokeDriver<{ readonly windows: ReadonlyArray<RawWindowRow> }>(
        "windowState",
        { hwnd: target.hwnd, mode: input.action },
      );
      const updated = annotateWindows(updatedRaw.windows ?? [], policy);
      const nextActive = updated.find((w) => w.isForeground);
      return {
        windows: updated,
        ...(nextActive === undefined ? {} : { activeWindow: nextActive }),
      };
    },
  );

  const tree: ComputerUseServiceShape["tree"] = Effect.fn("ComputerUseService.tree")(
    function* (input) {
      const { windows: current, policy } = yield* listAnnotatedWindows();
      const target = matchWindow(current, input);
      if (!target) {
        return yield* new ComputerUseWindowNotFoundError({
          query: input.hwnd ?? input.titleIncludes ?? "foreground",
        });
      }
      const blocked = isWindowBlocked(target, policy);
      if (blocked.blocked) {
        return yield* new ComputerUseBlockedError({
          target: target.title || target.processName,
          reason: blocked.reason ?? "Window is protected by safety policy.",
        });
      }
      const raw = yield* invokeDriver<{
        readonly elements: ReadonlyArray<ComputerUiElement>;
        readonly truncated: boolean;
      }>("tree", {
        hwnd: target.hwnd,
        maxDepth: input.maxDepth ?? 6,
        maxElements: input.maxElements ?? 120,
        interactiveOnly: input.interactiveOnly ?? true,
      });
      const safeElements = redactSensitiveElements(raw.elements ?? [], policy);
      yield* Ref.set(lastElementsRef, safeElements);
      return {
        window: target,
        elements: safeElements,
        truncated: raw.truncated === true,
      };
    },
  );

  const screenshot: ComputerUseServiceShape["screenshot"] = Effect.fn(
    "ComputerUseService.screenshot",
  )(function* (input) {
    const { windows: current, activeWindow, policy } = yield* listAnnotatedWindows();
    let region = input.region;
    if (input.hwnd && !region) {
      const target = current.find((w) => w.hwnd === input.hwnd);
      if (!target) {
        return yield* new ComputerUseWindowNotFoundError({ query: input.hwnd });
      }
      const blocked = isWindowBlocked(target, policy);
      if (blocked.blocked) {
        return yield* new ComputerUseBlockedError({
          target: target.title || target.processName,
          reason: blocked.reason ?? "Window is protected by safety policy.",
        });
      }
      region = target.bounds;
    }
    const raw = yield* invokeDriver<{
      readonly transform: ComputerCoordinateTransform;
      readonly data: string;
      readonly width: number;
      readonly height: number;
      readonly ocrLines?: ReadonlyArray<ComputerOcrLine>;
    }>("screenshot", {
      ...(region === undefined ? {} : { region }),
      ...(input.monitorIndex === undefined ? {} : { monitorIndex: input.monitorIndex }),
      maxWidth: input.maxWidth ?? 1280,
      includeOcr: input.includeOcr === true,
    });
    yield* Ref.set(lastTransformRef, raw.transform);
    const includePixels = input.includeImage !== false || input.save === true;
    return {
      ...(activeWindow === undefined ? {} : { activeWindow }),
      transform: raw.transform,
      ...(raw.ocrLines === undefined ? {} : { ocrLines: raw.ocrLines }),
      screenshot: {
        mimeType: "image/png" as const,
        ...(includePixels ? { data: raw.data } : {}),
        width: raw.width,
        height: raw.height,
      },
    };
  });

  const findElement = Effect.fnUntraced(function* (query: {
    readonly ref?: string | undefined;
    readonly name?: string | undefined;
    readonly automationId?: string | undefined;
    readonly controlType?: string | undefined;
  }) {
    let elements = yield* Ref.get(lastElementsRef);
    if (elements.length === 0) {
      const fresh = yield* tree({});
      elements = fresh.elements;
    }
    const match = (list: ReadonlyArray<ComputerUiElement>) => {
      if (query.ref) return list.find((el) => el.ref === query.ref);
      if (query.automationId) return list.find((el) => el.automationId === query.automationId);
      if (query.name) {
        const needle = query.name.trim().toLowerCase();
        const byExact = list.find(
          (el) =>
            el.name.trim().toLowerCase() === needle &&
            (!query.controlType ||
              el.controlType.toLowerCase() === query.controlType.toLowerCase()),
        );
        if (byExact) return byExact;
        return list.find(
          (el) =>
            el.name.toLowerCase().includes(needle) &&
            (!query.controlType ||
              el.controlType.toLowerCase() === query.controlType.toLowerCase()),
        );
      }
      return undefined;
    };
    let found = match(elements);
    if (!found && !query.ref) {
      const refreshed = yield* tree({});
      found = match(refreshed.elements);
    }
    if (!found) {
      return yield* new ComputerUseElementNotFoundError({
        query: query.ref ?? query.automationId ?? query.name ?? "element",
      });
    }
    return found;
  });

  const assertForegroundSafe = Effect.fnUntraced(function* () {
    const { activeWindow, policy } = yield* listAnnotatedWindows();
    if (policy.paused) return yield* new ComputerUsePausedError({});
    if (activeWindow) {
      const blocked = isWindowBlocked(activeWindow, policy);
      if (blocked.blocked) {
        return yield* new ComputerUseBlockedError({
          target: activeWindow.title || activeWindow.processName,
          reason: blocked.reason ?? "Foreground window is protected by safety policy.",
        });
      }
    }
    return { activeWindow, policy };
  });

  const act: ComputerUseServiceShape["act"] = Effect.fn("ComputerUseService.act")(
    function* (input) {
      yield* requireWindows();
      const stopOnError = input.stopOnError ?? true;
      const results: Array<ComputerActStepResult> = [];
      let completedSteps = 0;

      for (let index = 0; index < input.steps.length; index += 1) {
        const step = input.steps[index]!;
        const stepEffect = Effect.gen(function* () {
          const policy = yield* Ref.get(policyRef);
          if (policy.paused) return yield* new ComputerUsePausedError({});

          if (step.action === "wait") {
            yield* Effect.sleep(Duration.millis(step.waitMs ?? 250));
            return {};
          }

          if (step.action === "focusWindow") {
            yield* windows({
              action: "focus",
              ...(step.hwnd === undefined ? {} : { hwnd: step.hwnd }),
              ...(step.titleIncludes === undefined ? {} : { titleIncludes: step.titleIncludes }),
            });
            return {};
          }

          const { policy: activePolicy } = yield* assertForegroundSafe();
          const transform = yield* Ref.get(lastTransformRef);

          switch (step.action) {
            case "click": {
              if (step.x === undefined || step.y === undefined) {
                return yield* new ComputerUseDriverError({
                  operation: "click",
                  reason: "Step 'click' requires x and y coordinates.",
                });
              }
              const point = toScreenPoint(step.x, step.y, step.coordinateSpace, transform);
              yield* invokeDriver("click", {
                x: point.x,
                y: point.y,
                button: step.button ?? "left",
                clickCount: step.clickCount ?? 1,
              });
              return { resolvedPoint: point };
            }
            case "move": {
              if (step.x === undefined || step.y === undefined) {
                return yield* new ComputerUseDriverError({
                  operation: "move",
                  reason: "Step 'move' requires x and y coordinates.",
                });
              }
              const point = toScreenPoint(step.x, step.y, step.coordinateSpace, transform);
              yield* invokeDriver("move", { x: point.x, y: point.y });
              return { resolvedPoint: point };
            }
            case "drag": {
              if (
                step.x === undefined ||
                step.y === undefined ||
                step.toX === undefined ||
                step.toY === undefined
              ) {
                return yield* new ComputerUseDriverError({
                  operation: "drag",
                  reason: "Step 'drag' requires x, y, toX, and toY coordinates.",
                });
              }
              const from = toScreenPoint(step.x, step.y, step.coordinateSpace, transform);
              const to = toScreenPoint(step.toX, step.toY, step.coordinateSpace, transform);
              yield* invokeDriver("drag", {
                x: from.x,
                y: from.y,
                toX: to.x,
                toY: to.y,
                button: step.button ?? "left",
              });
              return { resolvedPoint: to };
            }
            case "scroll": {
              const point =
                step.x !== undefined && step.y !== undefined
                  ? toScreenPoint(step.x, step.y, step.coordinateSpace, transform)
                  : undefined;
              yield* invokeDriver("scroll", {
                ...(point ? { x: point.x, y: point.y } : {}),
                deltaX: step.deltaX ?? 0,
                deltaY: step.deltaY ?? 0,
              });
              return point ? { resolvedPoint: point } : {};
            }
            case "type": {
              if (step.text === undefined) {
                return yield* new ComputerUseDriverError({
                  operation: "type",
                  reason: "Step 'type' requires text.",
                });
              }
              yield* invokeDriver("type", { text: step.text, clear: step.clear === true });
              return {};
            }
            case "press": {
              if (!step.key) {
                return yield* new ComputerUseDriverError({
                  operation: "press",
                  reason: "Step 'press' requires key.",
                });
              }
              const danger = isDangerousHotkey(step.key, step.modifiers);
              if (danger) {
                return yield* new ComputerUseBlockedError({
                  target: `${(step.modifiers ?? []).join("+")}+${step.key}`,
                  reason: danger,
                });
              }
              yield* invokeDriver("press", {
                key: step.key,
                modifiers: step.modifiers ?? [],
              });
              return {};
            }
            case "clickElement": {
              const el = yield* findElement(step);
              const blockedReason = checkElementAccess(el, activePolicy);
              if (blockedReason) {
                return yield* new ComputerUseBlockedError({
                  target: el.name || el.ref,
                  reason: blockedReason,
                });
              }
              yield* invokeDriver("click", {
                x: el.center.x,
                y: el.center.y,
                button: step.button ?? "left",
                clickCount: step.clickCount ?? 1,
              });
              return { resolvedPoint: el.center, matchedRef: el.ref };
            }
            case "typeElement": {
              if (step.text === undefined) {
                return yield* new ComputerUseDriverError({
                  operation: "typeElement",
                  reason: "Step 'typeElement' requires text.",
                });
              }
              const el = yield* findElement(step);
              const blockedReason = checkElementAccess(el, activePolicy);
              if (blockedReason) {
                return yield* new ComputerUseBlockedError({
                  target: el.name || el.ref,
                  reason: blockedReason,
                });
              }
              yield* invokeDriver("click", {
                x: el.center.x,
                y: el.center.y,
                button: "left",
                clickCount: 1,
              });
              yield* Effect.sleep(Duration.millis(40));
              yield* invokeDriver("type", { text: step.text, clear: step.clear === true });
              return { resolvedPoint: el.center, matchedRef: el.ref };
            }
          }
        });

        const outcome = yield* stepEffect.pipe(
          Effect.map((data) => ({ ok: true as const, data })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );

        if (outcome.ok) {
          completedSteps += 1;
          results.push({
            index,
            action: step.action,
            ok: true,
            ...(outcome.data.resolvedPoint === undefined
              ? {}
              : { resolvedPoint: outcome.data.resolvedPoint }),
            ...(outcome.data.matchedRef === undefined
              ? {}
              : { matchedRef: outcome.data.matchedRef }),
          });
        } else {
          results.push({
            index,
            action: step.action,
            ok: false,
            error: outcome.error.message,
          });
          if (stopOnError) break;
        }
      }

      const finalWindows = yield* listAnnotatedWindows().pipe(
        Effect.orElseSucceed(() => ({ activeWindow: undefined })),
      );
      return {
        completedSteps,
        totalSteps: input.steps.length,
        ...(finalWindows.activeWindow === undefined
          ? {}
          : { activeWindow: finalWindows.activeWindow }),
        results,
      };
    },
  );

  return ComputerUseService.of({
    safety,
    windows,
    tree,
    screenshot,
    act,
  });
});

export const layer = Layer.effect(
  ComputerUseService,
  makeWithDriver(() => new WarmWindowsWorker()),
);
