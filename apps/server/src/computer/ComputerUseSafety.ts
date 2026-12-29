import type {
  ComputerActionStep,
  ComputerCoordinateTransform,
  ComputerPoint,
  ComputerUiElement,
  ComputerWindowInfo,
} from "@t3tools/contracts/computerUse";

export const DEFAULT_BLOCKED_PROCESSES: ReadonlyArray<string> = [
  "1password",
  "bitwarden",
  "keepass",
  "keepassxc",
  "lastpass",
  "dashlane",
  "enpass",
  "credentialuibroker",
  "consent",
  "lockapp",
  "logonui",
  "secinit",
];

export const DEFAULT_BLOCKED_TITLE_PATTERNS: ReadonlyArray<string> = [
  "windows security",
  "segurança do windows",
  "user account control",
  "controle de conta de usuário",
  "1password",
  "bitwarden",
  "keepass",
];

export interface ComputerSafetyPolicy {
  readonly paused: boolean;
  readonly blockPasswordFields: boolean;
  readonly blockedProcesses: ReadonlyArray<string>;
  readonly blockedTitlePatterns: ReadonlyArray<string>;
}

export const defaultSafetyPolicy = (): ComputerSafetyPolicy => ({
  paused: false,
  blockPasswordFields: true,
  blockedProcesses: [...DEFAULT_BLOCKED_PROCESSES],
  blockedTitlePatterns: [...DEFAULT_BLOCKED_TITLE_PATTERNS],
});

const normalizeToken = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, "");

export const isWindowBlocked = (
  window: Pick<ComputerWindowInfo, "processName" | "title">,
  policy: ComputerSafetyPolicy,
): { readonly blocked: boolean; readonly reason?: string } => {
  const processName = normalizeToken(window.processName);
  const title = window.title.trim().toLowerCase();

  for (const blocked of policy.blockedProcesses) {
    const token = normalizeToken(blocked);
    if (token.length > 0 && (processName === token || processName.includes(token))) {
      return {
        blocked: true,
        reason: `Process "${window.processName}" is protected by the sensitive-window safety policy.`,
      };
    }
  }

  for (const pattern of policy.blockedTitlePatterns) {
    const token = pattern.trim().toLowerCase();
    if (token.length > 0 && title.includes(token)) {
      return {
        blocked: true,
        reason: `Window title "${window.title}" matches protected pattern "${pattern}".`,
      };
    }
  }

  return { blocked: false };
};

export const isDangerousHotkey = (
  key: string | undefined,
  modifiers: ReadonlyArray<string> | undefined,
): string | undefined => {
  if (!key) return undefined;
  const normalizedKey = key.trim().toLowerCase();
  const mods = new Set((modifiers ?? []).map((mod) => mod.trim().toLowerCase()));
  if (
    mods.has("ctrl") &&
    mods.has("alt") &&
    (normalizedKey === "delete" || normalizedKey === "del")
  ) {
    return "Ctrl+Alt+Delete is blocked by the Computer Use safety policy.";
  }
  if (mods.has("win") && normalizedKey === "l") {
    return "Win+L (lock workstation) is blocked by the Computer Use safety policy.";
  }
  return undefined;
};

export const checkElementAccess = (
  element: Pick<ComputerUiElement, "name" | "isPassword">,
  policy: ComputerSafetyPolicy,
): string | undefined => {
  if (policy.blockPasswordFields && element.isPassword) {
    return `Element "${element.name || "password field"}" is marked as a password field and protected by safety policy.`;
  }
  return undefined;
};

export const toScreenPoint = (
  x: number,
  y: number,
  space: ComputerActionStep["coordinateSpace"],
  transform: ComputerCoordinateTransform | undefined,
): ComputerPoint => {
  if (space === "lastCapture" && transform) {
    return {
      x: Math.round(transform.originX + x * transform.scaleX),
      y: Math.round(transform.originY + y * transform.scaleY),
    };
  }
  return { x: Math.round(x), y: Math.round(y) };
};

export const redactSensitiveElements = (
  elements: ReadonlyArray<ComputerUiElement>,
  policy: ComputerSafetyPolicy,
): ReadonlyArray<ComputerUiElement> =>
  elements.map((element) =>
    policy.blockPasswordFields && element.isPassword && element.value !== undefined
      ? { ...element, value: "••••••••" }
      : element,
  );
