import { CONFIG_DIR_NAME, getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const NAME = "llm-speed";
const CONFIG = `${NAME}.json`;
const TIERS = { fast: "priority", ultrafast: "ultrafast" } as const;
type Boost = keyof typeof TIERS;
type Mode = "standard" | Boost;
type Setting = Mode | "inherit";
const SCOPES = ["session", "project", "global"] as const;
type Scope = (typeof SCOPES)[number];
type Preferences = Partial<Record<Scope, Mode>>;

// Known Codex-plan catalog when the Codex CLI cache is absent or lacks a model.
const FAST_MODELS = new Set([
  "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-astra", "gpt-6-luna",
  "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol",
]);

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function isMode(value: unknown): value is Mode {
  return value === "standard" || value === "fast" || value === "ultrafast";
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function readCatalog(): Map<string, Set<Boost>> {
  const result = new Map<string, Set<Boost>>();
  try {
    const models = object(readJson(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json")))?.models;
    if (!Array.isArray(models)) return result;
    for (const row of models) {
      const model = object(row);
      if (typeof model?.slug !== "string") continue;
      const tiers = new Set<Boost>();
      if (Array.isArray(model.service_tiers)) {
        for (const rowTier of model.service_tiers) {
          const id = object(rowTier)?.id;
          if (id === "priority" || id === "fast") tiers.add("fast");
          if (id === "ultrafast") tiers.add("ultrafast");
        }
      } else if (Array.isArray(model.additional_speed_tiers)) {
        for (const id of model.additional_speed_tiers) {
          if (id === "fast" || id === "ultrafast") tiers.add(id);
        }
      } else {
        continue;
      }
      result.set(model.slug, tiers);
    }
  } catch {
    // The CLI cache is optional; do not touch Codex credentials or fetch a catalog.
  }
  return result;
}

function configPath(scope: Exclude<Scope, "session">, ctx: ExtensionContext): string {
  return scope === "global" ? join(getAgentDir(), CONFIG) : join(ctx.cwd, CONFIG_DIR_NAME, CONFIG);
}

function writeSetting(path: string, mode: Setting): void {
  if (mode === "inherit") {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ mode }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function isCodex(model: ExtensionContext["model"]): boolean {
  return model?.provider === "openai-codex" && model.api === "openai-codex-responses";
}

export default function (pi: ExtensionAPI) {
  const prefs: Preferences = {};
  const configErrors = new Map<Scope, string>();
  let catalog = new Map<string, Set<Boost>>();

  const current = () => {
    const scope = SCOPES.find((scope) => prefs[scope] !== undefined);
    return scope ? { mode: prefs[scope]!, scope } : { mode: "standard" as const, scope: undefined };
  };

  function canBoost(model: ExtensionContext["model"], mode: Boost): boolean {
    if (!model || !isCodex(model)) return false;
    return catalog.get(model.id)?.has(mode)
      ?? (mode === "fast" ? FAST_MODELS.has(model.id) : model.id === "gpt-6.2-sol");
  }

  function restoreSession(ctx: ExtensionContext) {
    const entry = ctx.sessionManager.getBranch().findLast((entry) =>
      entry.type === "custom" && entry.customType === NAME &&
      (isMode(object(entry.data)?.mode) || object(entry.data)?.mode === "inherit"),
    );
    const mode = entry?.type === "custom" ? object(entry.data)?.mode : undefined;
    prefs.session = isMode(mode) ? mode : undefined;
  }

  function loadDefaults(ctx: ExtensionContext) {
    for (const scope of ["project", "global"] as const) {
      prefs[scope] = undefined;
      if (scope === "project" && !ctx.isProjectTrusted()) {
        configErrors.delete(scope);
        continue;
      }
      const path = configPath(scope, ctx);
      try {
        const data = readJson(path);
        const mode = object(data)?.mode;
        if (isMode(mode)) prefs[scope] = mode;
        else if (data !== undefined) throw new Error("expected mode: standard, fast, or ultrafast");
        configErrors.delete(scope);
      } catch (error) {
        const detail = error instanceof SyntaxError ? "invalid JSON" : error instanceof Error ? error.message : String(error);
        const message = `Ignoring ${path}: ${detail}`;
        if (ctx.hasUI && configErrors.get(scope) !== message) ctx.ui.notify(message, "warning");
        configErrors.set(scope, message);
      }
    }
  }

  function updateStatus(ctx: ExtensionContext, model = ctx.model) {
    if (!ctx.hasUI) return;
    const { mode } = current();
    ctx.ui.setStatus(NAME, mode !== "standard" && canBoost(model, mode)
      ? (mode === "fast" ? "⚡ Fast" : "⚡⚡ Ultrafast") : undefined);
  }

  function showSettings(ctx: ExtensionContext) {
    const { mode, scope } = current();
    const disabled = mode !== "standard" && !canBoost(ctx.model, mode);
    const scopes = SCOPES.map((key) => `${key}=${key === "project" && !ctx.isProjectTrusted()
      ? "untrusted" : prefs[key] ?? "inherit"}`).join(", ");
    const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "no model selected";
    ctx.ui.notify(`Codex speed: ${mode} (${scope ?? "default"})${disabled ? ` — inactive for ${model}` : ""}. ${scopes}.`,
      disabled ? "warning" : "info");
  }

  pi.on("session_start", (_event, ctx) => {
    catalog = readCatalog();
    restoreSession(ctx);
    loadDefaults(ctx);
    updateStatus(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    restoreSession(ctx);
    updateStatus(ctx);
  });
  pi.on("model_select", (event, ctx) => updateStatus(ctx, event.model));
  pi.on("before_agent_start", (_event, ctx) => {
    loadDefaults(ctx);
    updateStatus(ctx);
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    const body = object(payload);
    if (!body || !isCodex(ctx.model) || body.model !== ctx.model?.id) return;
    const { mode, scope } = current();
    if (mode !== "standard") {
      if (canBoost(ctx.model, mode)) return { ...body, service_tier: TIERS[mode] };
      return;
    }
    if (scope) return { ...body, service_tier: "default" };
  });

  async function runCommand(boost: Boost | undefined, args: string, ctx: ExtensionContext) {
    const words = args.trim() ? args.trim().toLowerCase().split(/\s+/) : [];
    const mode = boost ?? words.shift() ?? "status";
    const scopeArg = words.shift();
    const scope = SCOPES.find((item) => item === (scopeArg ?? "session"));
    if (!scope || words.length || !(isMode(mode) || mode === "inherit" || (mode === "status" && !scopeArg))) {
      ctx.ui.notify(boost ? `Usage: /${boost} [session|project|global]`
        : "Usage: /speed [status | <standard|fast|ultrafast|inherit> [session|project|global]]", "error");
      return;
    }

    try {
      if (mode !== "status") {
        if (scope === "session") pi.appendEntry(NAME, { mode });
        else {
          if (scope === "project" && !ctx.isProjectTrusted()) {
            ctx.ui.notify("Trust this project before setting project speed.", "error");
            return;
          }
          writeSetting(configPath(scope, ctx), mode);
        }
      }
      catalog = readCatalog();
      restoreSession(ctx);
      loadDefaults(ctx);
      updateStatus(ctx);
      showSettings(ctx);
    } catch (error) {
      ctx.ui.notify(`Could not set Codex speed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  }

  const completions = (choices: readonly string[], prefix: string) =>
    choices.filter((choice) => choice.startsWith(prefix)).map((value) => ({ value, label: value }));

  for (const boost of ["fast", "ultrafast"] as const) {
    pi.registerCommand(boost, {
      description: `Set Codex ${boost} speed [session|project|global]`,
      handler: (args, ctx) => runCommand(boost, args, ctx),
      getArgumentCompletions: (prefix) => completions(SCOPES, prefix),
    });
  }
  pi.registerCommand("speed", {
    description: "Show Codex speed or set standard, fast, ultrafast, or inherit",
    handler: (args, ctx) => runCommand(undefined, args, ctx),
    getArgumentCompletions: (prefix) => {
      const [mode, scope, ...extra] = prefix.split(/\s+/);
      if (scope === undefined) return completions(["status", "standard", "fast", "ultrafast", "inherit"], mode);
      if (extra.length || !(isMode(mode) || mode === "inherit")) return null;
      return completions(SCOPES, scope).map(({ value, label }) => ({ value: `${mode} ${value}`, label }));
    },
  });
}
