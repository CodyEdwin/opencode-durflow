import type { Context as PluginContext } from "@opencode/plugin/promise/plugin";
import { ConfigurationError, DurflowError } from "../core/errors.js";
import { extractFinalAssistant, normalizeDefaultModel } from "./extract.js";
import { normalizeTranscript, type AgentTranscript } from "./transcript.js";
import {
  normalizeModelSpec,
  type CreateAgentSessionRequest,
  type DurflowHost as DurflowHostType,
  type GenerateRequest,
  type GenerateResult,
  type HostAgentResult,
  type ModelRef,
  type ModelSpec,
  type PromptSessionRequest,
} from "./types.js";

export interface OpenCodeHostOptions {
  directory: string;
  logger?: (level: "debug" | "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void;
}

function abortIfNeeded(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    throw reason instanceof Error ? reason : new DurflowError("Operation aborted.", { code: "aborted" });
  }
}

/**
 * OpenCode-backed host: LLM generation and full tool-using agents run through
 * the user's configured OpenCode providers (including OpenCode Go), using the
 * plugin context — no separate API keys.
 */
export function createOpenCodeHost(ctx: PluginContext, options: OpenCodeHostOptions): DurflowHostType {
  const anyCtx = ctx as any;
  const sessionApi = anyCtx.session;
  const modelApi = anyCtx.model;
  const log = options.logger ?? (() => undefined);

  async function resolveModel(spec?: ModelSpec): Promise<ModelRef | undefined> {
    if (spec !== undefined && spec !== null) return normalizeModelSpec(spec);
    try {
      const raw = await modelApi?.default?.();
      const model = normalizeDefaultModel(raw);
      if (model) return model;
    } catch (error) {
      log("warn", "Could not resolve default OpenCode model", { error: String(error) });
    }
    return undefined;
  }

  async function generateText(request: GenerateRequest): Promise<GenerateResult> {
    abortIfNeeded(request.signal);
    const generateApi = anyCtx.experimental?.generate ?? anyCtx.generate;
    const textFn = generateApi?.text;
    if (typeof textFn !== "function") {
      throw new ConfigurationError("This OpenCode runtime does not expose experimental.generate.text.");
    }
    const input: Record<string, unknown> = { prompt: request.prompt };
    if (request.model) input.model = request.model;
    const result = await textFn.call(generateApi, input);
    abortIfNeeded(request.signal);
    const text = typeof result?.text === "string" ? result.text : typeof result === "string" ? result : undefined;
    if (text === undefined) {
      throw new DurflowError("OpenCode generate.text returned no text.", { code: "invalid_host_result" });
    }
    return { text };
  }

  async function createSession(request: CreateAgentSessionRequest): Promise<{ sessionID: string }> {
    if (!sessionApi || typeof sessionApi.create !== "function") {
      throw new ConfigurationError("session.create is unavailable in this OpenCode runtime.");
    }
    const input: Record<string, unknown> = {
      title: request.title,
      location: { directory: options.directory },
    };
    if (request.agent) input.agent = request.agent;
    if (request.model) input.model = request.model;
    if (request.permissions) input.permissions = request.permissions;
    if (request.metadata) input.metadata = request.metadata;
    const created = await sessionApi.create(input);
    const sessionID =
      typeof created?.id === "string"
        ? created.id
        : typeof created?.data?.id === "string"
          ? created.data.id
          : undefined;
    if (!sessionID) throw new DurflowError("OpenCode session.create returned no session id.", { code: "invalid_host_result" });
    return { sessionID };
  }

  async function promptSession(request: PromptSessionRequest): Promise<void> {
    if (!sessionApi || typeof sessionApi.prompt !== "function") {
      throw new ConfigurationError("session.prompt is unavailable in this OpenCode runtime.");
    }
    await sessionApi.prompt({
      sessionID: request.sessionID,
      id: request.id,
      text: request.text,
      delivery: "steer",
    });
  }

  async function waitSession(sessionID: string, signal?: AbortSignal): Promise<void> {
    if (!sessionApi || typeof sessionApi.wait !== "function") {
      throw new ConfigurationError("session.wait is unavailable in this OpenCode runtime.");
    }
    abortIfNeeded(signal);
    if (!signal) {
      await sessionApi.wait({ sessionID });
      return;
    }
    const waitPromise = Promise.resolve(sessionApi.wait({ sessionID }));
    waitPromise.catch(() => undefined);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const reason = signal.reason;
        reject(reason instanceof Error ? reason : new DurflowError("Session wait aborted.", { code: "aborted" }));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      waitPromise.then(
        () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  async function readSessionResult(sessionID: string): Promise<HostAgentResult> {
    if (!sessionApi || typeof sessionApi.context !== "function") {
      throw new ConfigurationError("session.context is unavailable in this OpenCode runtime.");
    }
    const raw = await sessionApi.context({ sessionID });
    return extractFinalAssistant(raw, sessionID);
  }

  async function readSessionTranscript(sessionID: string, waitOptions: { active?: boolean } = {}): Promise<AgentTranscript> {
    if (!sessionApi || typeof sessionApi.context !== "function") {
      throw new ConfigurationError("session.context is unavailable in this OpenCode runtime.");
    }
    const raw = await sessionApi.context({ sessionID });
    return normalizeTranscript(raw, sessionID, { active: waitOptions.active });
  }

  async function deleteSession(sessionID: string): Promise<void> {
    if (sessionApi && typeof sessionApi.remove === "function") {
      await sessionApi.remove({ sessionID });
    }
  }

  return {
    name: "opencode",
    resolveModel,
    generateText,
    createSession,
    promptSession,
    waitSession,
    readSessionResult,
    readSessionTranscript,
    deleteSession,
  };
}
