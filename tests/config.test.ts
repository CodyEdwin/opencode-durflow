import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  configSchema,
  DEFAULTS,
  loadConfig,
  projectConfigPath,
  resolveConfig,
} from "../src/config.js";
import { tempProject } from "./helpers.js";

describe("config", () => {
  test("defaults resolve relative paths against the project directory", () => {
    const dir = tempProject();
    const config = loadConfig(dir);
    expect(config).toEqual({
      directory: dir,
      host: DEFAULTS.host,
      port: DEFAULTS.port,
      dbPath: join(dir, ".opencode", "durflow", "durflow.db"),
      workflowsDir: join(dir, ".opencode", "durflow", "workflows"),
      builtinWorkflows: true,
      ui: true,
      pollIntervalMs: 100,
      leaseMs: 10_000,
      maxConcurrentRuns: 4,
    });
  });

  test("loads .opencode/durflow.json and lets plugin options override it", () => {
    const dir = tempProject();
    expect(projectConfigPath(dir)).toBe(join(dir, ".opencode", "durflow.json"));
    writeFileSync(
      join(dir, ".opencode", "durflow.json"),
      JSON.stringify({
        host: "0.0.0.0",
        port: 5000,
        dbPath: "data/custom.db",
        workflowsDir: "/absolute/workflows",
        builtinWorkflows: false,
        ui: false,
        pollIntervalMs: 250,
        leaseMs: 30000,
        maxConcurrentRuns: 8,
      }),
    );
    const fromFile = loadConfig(dir);
    expect(fromFile).toMatchObject({
      host: "0.0.0.0",
      port: 5000,
      dbPath: join(dir, "data", "custom.db"),
      workflowsDir: "/absolute/workflows",
      builtinWorkflows: false,
      ui: false,
      pollIntervalMs: 250,
      leaseMs: 30_000,
      maxConcurrentRuns: 8,
    });

    const withOptions = loadConfig(dir, { port: 6000, ui: true, leaseMs: 5000, ignored: "x" });
    expect(withOptions.port).toBe(6000);
    expect(withOptions.ui).toBe(true);
    expect(withOptions.leaseMs).toBe(5000);
    expect(withOptions.host).toBe("0.0.0.0");
  });

  test("invalid or malformed config files fall back to defaults with a warning", () => {
    const dir = tempProject();
    writeFileSync(join(dir, ".opencode", "durflow.json"), "{not json");
    const originalError = console.error;
    const messages: string[] = [];
    console.error = (...args: unknown[]) => messages.push(args.map(String).join(" "));
    try {
      const config = loadConfig(dir);
      expect(config.port).toBe(DEFAULTS.port);
      expect(config.dbPath).toBe(join(dir, ".opencode", "durflow", "durflow.db"));
      expect(messages.some((line) => line.includes("Could not parse"))).toBe(true);
    } finally {
      console.error = originalError;
    }
  });

  test("ignores wrong types and clamps numeric ranges", () => {
    const dir = tempProject();
    const config = resolveConfig(dir, {
      host: "",
      port: 99999,
      pollIntervalMs: 1,
      leaseMs: 10,
      maxConcurrentRuns: 999,
      builtinWorkflows: "yes" as any,
      ui: 1 as any,
      dbPath: "  relative.db  ",
    });
    expect(config.host).toBe(DEFAULTS.host);
    expect(config.port).toBe(65535);
    expect(config.pollIntervalMs).toBe(10);
    expect(config.leaseMs).toBe(100);
    expect(config.maxConcurrentRuns).toBe(64);
    expect(config.builtinWorkflows).toBe(true);
    expect(config.ui).toBe(true);
    expect(config.dbPath).toBe(join(dir, "relative.db"));

    const clampedLow = resolveConfig(dir, { port: -5, pollIntervalMs: -5, leaseMs: -1, maxConcurrentRuns: 0 });
    expect(clampedLow.port).toBe(0);
    expect(clampedLow.pollIntervalMs).toBe(10);
    expect(clampedLow.leaseMs).toBe(100);
    expect(clampedLow.maxConcurrentRuns).toBe(1);

    expect(resolveConfig(dir, { port: Number.NaN, pollIntervalMs: Number.POSITIVE_INFINITY }).port).toBe(DEFAULTS.port);
    expect(resolveConfig(dir, undefined)).toEqual(loadConfig(dir));
    expect(resolveConfig(join(dir, "sub"), { dbPath: "/tmp/abs.db", workflowsDir: "./wf" })).toMatchObject({
      dbPath: "/tmp/abs.db",
      workflowsDir: join(dir, "sub", "wf"),
    });
  });

  test("examples/durflow.json is valid and matches the documented defaults", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, "..", "examples", "durflow.json"), "utf8"));
    const dir = tempProject();
    expect(resolveConfig(dir, raw)).toEqual(loadConfig(dir));
  });

  test("config schema exposes every option", () => {
    const schema = configSchema() as any;
    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties).sort()).toEqual([
      "builtinWorkflows",
      "dbPath",
      "host",
      "leaseMs",
      "maxConcurrentRuns",
      "pollIntervalMs",
      "port",
      "ui",
      "workflowsDir",
    ]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.port.default).toBe(4319);
  });
});
