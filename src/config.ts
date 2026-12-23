import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export interface DurflowConfig {
  /** Project root the plugin/runtime is bound to. */
  directory: string;
  /** Dashboard/API bind host. */
  host: string;
  /** Preferred dashboard/API port; the plugin increments on conflicts. */
  port: number;
  /** Absolute path to the SQLite database file. */
  dbPath: string;
  /** Absolute path to the user workflow directory. */
  workflowsDir: string;
  /** Register built-in demo workflows (durflow/approval, durflow/timer, ...). */
  builtinWorkflows: boolean;
  /** Enable the embedded HTTP API + web UI. */
  ui: boolean;
  /** Worker poll interval for timers and pending runs. */
  pollIntervalMs: number;
  /** Lease duration for worker ownership; expired leases are reclaimed. */
  leaseMs: number;
  /** Maximum concurrent run executions in this process. */
  maxConcurrentRuns: number;
}

export interface RawDurflowConfig {
  host?: string;
  port?: number;
  dbPath?: string;
  workflowsDir?: string;
  builtinWorkflows?: boolean;
  ui?: boolean;
  pollIntervalMs?: number;
  leaseMs?: number;
  maxConcurrentRuns?: number;
}

export const DEFAULTS = {
  host: "127.0.0.1",
  port: 4319,
  dbPath: ".opencode/durflow/durflow.db",
  workflowsDir: ".opencode/durflow/workflows",
  builtinWorkflows: true,
  ui: true,
  pollIntervalMs: 100,
  leaseMs: 10_000,
  maxConcurrentRuns: 4,
} as const;

export function projectConfigPath(directory: string): string {
  return join(directory, ".opencode", "durflow.json");
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function resolveFromDirectory(directory: string, value: string): string {
  return isAbsolute(value) ? value : resolve(directory, value);
}

export function resolveConfig(directory: string, raw?: RawDurflowConfig | undefined): DurflowConfig {
  const source = raw && typeof raw === "object" ? raw : {};
  const host = typeof source.host === "string" && source.host.trim() ? source.host.trim() : DEFAULTS.host;
  const dbPathRaw = typeof source.dbPath === "string" && source.dbPath.trim() ? source.dbPath.trim() : DEFAULTS.dbPath;
  const workflowsDirRaw =
    typeof source.workflowsDir === "string" && source.workflowsDir.trim() ? source.workflowsDir.trim() : DEFAULTS.workflowsDir;
  return {
    directory,
    host,
    port: clampInt(source.port, DEFAULTS.port, 0, 65_535),
    dbPath: resolveFromDirectory(directory, dbPathRaw),
    workflowsDir: resolveFromDirectory(directory, workflowsDirRaw),
    builtinWorkflows: typeof source.builtinWorkflows === "boolean" ? source.builtinWorkflows : DEFAULTS.builtinWorkflows,
    ui: typeof source.ui === "boolean" ? source.ui : DEFAULTS.ui,
    pollIntervalMs: clampInt(source.pollIntervalMs, DEFAULTS.pollIntervalMs, 10, 60_000),
    leaseMs: clampInt(source.leaseMs, DEFAULTS.leaseMs, 100, 3_600_000),
    maxConcurrentRuns: clampInt(source.maxConcurrentRuns, DEFAULTS.maxConcurrentRuns, 1, 64),
  };
}

/**
 * Load defaults <- project .opencode/durflow.json <- plugin options.
 * Read once when the OpenCode plugin loads; run /reload after editing.
 */
export function loadConfig(directory: string, options?: unknown): DurflowConfig {
  let raw: RawDurflowConfig = {};
  const path = projectConfigPath(directory);
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as RawDurflowConfig;
      if (parsed && typeof parsed === "object") raw = { ...raw, ...parsed };
    } catch (error) {
      console.error(`[opencode-durflow] Could not parse ${path}; using defaults: ${String(error)}`);
    }
  }
  if (options && typeof options === "object") {
    raw = { ...raw, ...(options as RawDurflowConfig) };
  }
  return resolveConfig(directory, raw);
}

export function configSchema(): Record<string, unknown> {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "Durflow project configuration",
    type: "object",
    additionalProperties: false,
    properties: {
      host: { type: "string", default: DEFAULTS.host },
      port: { type: "integer", minimum: 0, maximum: 65535, default: DEFAULTS.port },
      dbPath: { type: "string", default: DEFAULTS.dbPath },
      workflowsDir: { type: "string", default: DEFAULTS.workflowsDir },
      builtinWorkflows: { type: "boolean", default: DEFAULTS.builtinWorkflows },
      ui: { type: "boolean", default: DEFAULTS.ui },
      pollIntervalMs: { type: "integer", minimum: 10, maximum: 60000, default: DEFAULTS.pollIntervalMs },
      leaseMs: { type: "integer", minimum: 100, maximum: 3600000, default: DEFAULTS.leaseMs },
      maxConcurrentRuns: { type: "integer", minimum: 1, maximum: 64, default: DEFAULTS.maxConcurrentRuns },
    },
  };
}
