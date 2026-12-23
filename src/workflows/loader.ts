import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WorkflowValidationError } from "../core/errors.js";
import { builtinWorkflows } from "./builtin.js";
import { isWorkflowDefinition, type WorkflowDefinition } from "./types.js";

export interface WorkflowLoadError {
  file: string;
  error: string;
}

export interface WorkflowLoadResult {
  definitions: WorkflowDefinition[];
  errors: WorkflowLoadError[];
  files: string[];
}

const WORKFLOW_EXTENSIONS = new Set([".ts", ".mts", ".js", ".mjs"]);
const IGNORED_DIRS = new Set(["node_modules", "dist", ".git"]);
const WORKFLOW_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;

let importNonce = 0;

async function discoverFiles(directory: string, maxDepth = 3): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || depth >= maxDepth) continue;
        await walk(full, depth + 1);
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".d.ts")) continue;
        if (WORKFLOW_EXTENSIONS.has(extname(entry.name))) found.push(full);
      }
    }
  };
  await walk(directory, 0);
  return found;
}

function collectFromModule(mod: Record<string, any>): unknown[] {
  const collected: unknown[] = [];
  const push = (value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) push(item);
      return;
    }
    if (isWorkflowDefinition(value)) {
      if (!collected.includes(value)) collected.push(value);
      return;
    }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (Array.isArray(record.workflows)) push(record.workflows);
      if (record.default !== undefined) push(record.default);
    }
  };
  push(mod.default);
  push(mod.workflows);
  return collected;
}

function normalizeLoaded(candidate: unknown, file: string): WorkflowDefinition {
  if (!isWorkflowDefinition(candidate)) {
    throw new WorkflowValidationError(
      "Export must be a workflow object like `export default { name, description, inputExample, async handler(ctx, input) { ... } }`.",
    );
  }
  if (!WORKFLOW_NAME_PATTERN.test(candidate.name)) {
    throw new WorkflowValidationError(`Invalid workflow name "${candidate.name}".`);
  }
  return {
    name: candidate.name,
    description: candidate.description,
    inputExample: candidate.inputExample,
    builtIn: false,
    source: file,
    handler: candidate.handler,
  };
}

/**
 * Import a single workflow module. Each call uses a cache-busting query so
 * editing a workflow file and reloading picks up the new code.
 */
export async function importWorkflowFile(file: string): Promise<{ definitions: WorkflowDefinition[]; errors: WorkflowLoadError[] }> {
  const absolute = resolve(file);
  const definitions: WorkflowDefinition[] = [];
  const errors: WorkflowLoadError[] = [];
  try {
    const info = await stat(absolute);
    importNonce += 1;
    const url = `${pathToFileURL(absolute).href}?durflow=${info.mtimeMs}.${importNonce}`;
    const mod = (await import(url)) as Record<string, any>;
    const candidates = collectFromModule(mod);
    if (candidates.length === 0) {
      errors.push({
        file: absolute,
        error: "No workflow export found. Use `export default { name, handler }` or `export const workflows = [...]`.",
      });
      return { definitions, errors };
    }
    for (const candidate of candidates) {
      try {
        definitions.push(normalizeLoaded(candidate, absolute));
      } catch (error) {
        errors.push({ file: absolute, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch (error) {
    errors.push({ file: absolute, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  }
  return { definitions, errors };
}

/** Load user workflow files from a directory (recursive up to depth 3). */
export async function loadWorkflowFiles(directory: string): Promise<{
  definitions: WorkflowDefinition[];
  errors: WorkflowLoadError[];
  files: string[];
}> {
  const root = resolve(directory);
  if (!existsSync(root)) return { definitions: [], errors: [], files: [] };
  const files = await discoverFiles(root);
  const definitions: WorkflowDefinition[] = [];
  const errors: WorkflowLoadError[] = [];
  const byName = new Map<string, string>();
  for (const file of files) {
    const loaded = await importWorkflowFile(file);
    errors.push(...loaded.errors);
    for (const definition of loaded.definitions) {
      const previous = byName.get(definition.name);
      if (previous) {
        errors.push({
          file,
          error: `Duplicate workflow name "${definition.name}" (already defined in ${relative(root, previous)}).`,
        });
        continue;
      }
      byName.set(definition.name, file);
      definitions.push(definition);
    }
  }
  return { definitions, errors, files };
}

/**
 * Load built-in workflows (optional) merged with user workflow files. User
 * definitions override built-ins with the same name.
 */
export async function loadWorkflowSet(options: {
  workflowsDir: string;
  includeBuiltins?: boolean;
}): Promise<WorkflowLoadResult & { userCount: number; builtinCount: number }> {
  const user = await loadWorkflowFiles(options.workflowsDir);
  const merged = new Map<string, WorkflowDefinition>();
  let builtinCount = 0;
  if (options.includeBuiltins !== false) {
    for (const definition of builtinWorkflows()) {
      merged.set(definition.name, definition);
      builtinCount += 1;
    }
  }
  for (const definition of user.definitions) merged.set(definition.name, definition);
  return {
    definitions: Array.from(merged.values()),
    errors: user.errors,
    files: user.files,
    userCount: user.definitions.length,
    builtinCount,
  };
}
