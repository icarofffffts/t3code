import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ComputerUseSafety from "./ComputerUseSafety.ts";
import * as ComputerUseService from "./ComputerUseService.ts";

describe("ComputerUseSafety pure helpers", () => {
  it("blocks password managers and Windows security prompts by process or title", () => {
    const policy = ComputerUseSafety.defaultSafetyPolicy();
    expect(
      ComputerUseSafety.isWindowBlocked({ processName: "1Password.exe", title: "Vault" }, policy)
        .blocked,
    ).toBe(true);
    expect(
      ComputerUseSafety.isWindowBlocked(
        { processName: "explorer", title: "Controle de Conta de Usuário" },
        policy,
      ).blocked,
    ).toBe(true);
    expect(
      ComputerUseSafety.isWindowBlocked(
        { processName: "notepad", title: "notes.txt - Notepad" },
        policy,
      ).blocked,
    ).toBe(false);
  });

  it("blocks dangerous system hotkeys while allowing normal shortcuts", () => {
    expect(ComputerUseSafety.isDangerousHotkey("Delete", ["Ctrl", "Alt"])).toBeDefined();
    expect(ComputerUseSafety.isDangerousHotkey("l", ["Win"])).toBeDefined();
    expect(ComputerUseSafety.isDangerousHotkey("c", ["Ctrl"])).toBeUndefined();
  });

  it("scales coordinates accurately from lastCapture image space to physical screen pixels", () => {
    const transform = {
      originX: 1920,
      originY: 0,
      scaleX: 1.5,
      scaleY: 1.5,
      captureWidth: 1920,
      captureHeight: 1080,
      imageWidth: 1280,
      imageHeight: 720,
    };
    expect(ComputerUseSafety.toScreenPoint(100, 200, "lastCapture", transform)).toEqual({
      x: 2070,
      y: 300,
    });
    expect(ComputerUseSafety.toScreenPoint(100, 200, "screen", transform)).toEqual({
      x: 100,
      y: 200,
    });
  });

  it("redacts values of password UIA elements when blockPasswordFields is enabled", () => {
    const policy = ComputerUseSafety.defaultSafetyPolicy();
    const elements = ComputerUseSafety.redactSensitiveElements(
      [
        {
          ref: "uia-1",
          name: "Password",
          controlType: "Edit",
          bounds: { x: 10, y: 10, width: 100, height: 30 },
          center: { x: 60, y: 25 },
          enabled: true,
          focusable: true,
          isPassword: true,
          value: "super-secret",
        },
      ],
      policy,
    );
    expect(elements[0]?.value).toBe("••••••••");
  });
});

interface MockCall {
  readonly op: string;
  readonly params: Record<string, unknown>;
}

const makeMockComputerLayer = (options?: {
  readonly platform?: NodeJS.Platform;
  readonly foregroundProcess?: string;
  readonly foregroundTitle?: string;
}) => {
  const calls: Array<MockCall> = [];
  const driver: ComputerUseService.ComputerUseDriver = {
    call: async <A>(op: string, params: Record<string, unknown>): Promise<A> => {
      calls.push({ op, params });
      if (op === "listWindows" || op === "windowState") {
        return {
          windows: [
            {
              hwnd: "1001",
              title: options?.foregroundTitle ?? "Notes - Notepad",
              processName: options?.foregroundProcess ?? "notepad",
              processId: 4242,
              bounds: { x: 0, y: 0, width: 1200, height: 800 },
              isForeground: true,
              isMinimized: false,
            },
            {
              hwnd: "2002",
              title: "1Password",
              processName: "1password",
              processId: 9001,
              bounds: { x: 100, y: 100, width: 800, height: 600 },
              isForeground: false,
              isMinimized: false,
            },
          ],
        } as A;
      }
      if (op === "tree") {
        return {
          elements: [
            {
              ref: "uia-1",
              name: "Save",
              controlType: "Button",
              automationId: "btn-save",
              bounds: { x: 20, y: 40, width: 80, height: 30 },
              center: { x: 60, y: 55 },
              enabled: true,
              focusable: true,
              isPassword: false,
            },
            {
              ref: "uia-2",
              name: "Master Password",
              controlType: "Edit",
              bounds: { x: 20, y: 90, width: 200, height: 30 },
              center: { x: 120, y: 105 },
              enabled: true,
              focusable: true,
              isPassword: true,
              value: "secret-123",
            },
          ],
          truncated: false,
        } as A;
      }
      if (op === "screenshot") {
        return {
          transform: {
            originX: 0,
            originY: 0,
            scaleX: 2,
            scaleY: 2,
            captureWidth: 2560,
            captureHeight: 1440,
            imageWidth: 1280,
            imageHeight: 720,
          },
          data: Buffer.from("png").toString("base64"),
          width: 1280,
          height: 720,
          ocrLines: [{ text: "Save", bounds: { x: 40, y: 80, width: 60, height: 20 } }],
        } as A;
      }
      return { ok: true } as A;
    },
    dispose: () => {},
  };

  const layer = Layer.effect(
    ComputerUseService.ComputerUseService,
    ComputerUseService.makeWithDriver(() => driver),
  ).pipe(Layer.provide(Layer.succeed(HostProcess.Platform, options?.platform ?? "win32")));

  return { layer, calls };
};

describe("ComputerUseService", () => {
  it.effect("executes screenshot scaling, UIA element lookup, and batched Win32 actions", () => {
    const { layer, calls } = makeMockComputerLayer();
    return Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;

      const shot = yield* service.screenshot({ includeOcr: true });
      expect(shot.transform.scaleX).toBe(2);
      expect(shot.ocrLines?.[0]?.text).toBe("Save");

      const uiTree = yield* service.tree({});
      expect(uiTree.elements[0]?.ref).toBe("uia-1");
      expect(uiTree.elements[1]?.value).toBe("••••••••");

      const batch = yield* service.act({
        steps: [
          { action: "click", x: 100, y: 50, coordinateSpace: "lastCapture" },
          { action: "clickElement", ref: "uia-1" },
          { action: "press", key: "Enter" },
        ],
      });
      expect(batch.completedSteps).toBe(3);
      expect(batch.results[0]?.resolvedPoint).toEqual({ x: 200, y: 100 });
      expect(batch.results[1]?.matchedRef).toBe("uia-1");
      expect(batch.results[1]?.resolvedPoint).toEqual({ x: 60, y: 55 });

      const clickCalls = calls.filter((c) => c.op === "click");
      expect(clickCalls).toHaveLength(2);
      expect(clickCalls[0]?.params).toMatchObject({ x: 200, y: 100, button: "left" });
      expect(clickCalls[1]?.params).toMatchObject({ x: 60, y: 55, button: "left" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("blocks password fields, sensitive windows, and honors the safety kill-switch", () => {
    const { layer } = makeMockComputerLayer();
    return Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;

      yield* service.tree({});
      const passwordAttempt = yield* service.act({
        steps: [{ action: "typeElement", ref: "uia-2", text: "my-pass" }],
      });
      expect(passwordAttempt.completedSteps).toBe(0);
      expect(passwordAttempt.results[0]?.ok).toBe(false);
      expect(passwordAttempt.results[0]?.error).toContain("password field");

      const sensitiveFocus = yield* Effect.exit(service.windows({ action: "focus", hwnd: "2002" }));
      expect(Exit.isFailure(sensitiveFocus)).toBe(true);

      const paused = yield* service.safety({ action: "pause" });
      expect(paused.paused).toBe(true);

      const blockedWhilePaused = yield* service.act({
        steps: [{ action: "press", key: "Enter" }],
      });
      expect(blockedWhilePaused.completedSteps).toBe(0);
      expect(blockedWhilePaused.results[0]?.error).toContain("paused");

      const resumed = yield* service.safety({ action: "resume" });
      expect(resumed.paused).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails cleanly on non-Windows hosts", () => {
    const { layer } = makeMockComputerLayer({ platform: "linux" });
    return Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;
      const status = yield* service.safety({ action: "status" });
      expect(status.supported).toBe(false);
      const exit = yield* Effect.exit(service.windows({ action: "list" }));
      expect(Exit.isFailure(exit)).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});
