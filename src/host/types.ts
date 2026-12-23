import { ConfigurationError } from "../core/errors.js";
import type { AgentTranscript } from "./transcript.js";

export interface ModelRef {
  providerID: string;
  /** Model id used by generation/session APIs. */
  id: string;
  variant?: string;
}

export type ModelSpec = string | ModelRef;

export interface HostPermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

export interface GenerateRequest {
  prompt: string;
  model?: ModelRef;
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
}

export interface CreateAgentSessionRequest {
  title: string;
  agent?: string;
  model?: ModelRef;
  permissions?: HostPermissionRule[];
  metadata?: Record<string, unknown>;
}

export interface PromptSessionRequest {
  sessionID: string;
  /** Deterministic message id (msg_...) used for idempotent re-sends after crashes. */
  id: string;
  text: string;
}

export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cost?: number;
}

export interface HostAgentResult {
  text: string;
  sessionID: string;
  agent?: string;
  model?: string;
  messageID?: string;
  usage?: AgentUsage;
}

/**
 * Bridge between the Durflow engine and the host that provides models and
 * agents. The OpenCode host implements this with ctx.experimental.generate,
 * ctx.model and ctx.session; tests use in-memory fakes.
 */
export interface DurflowHost {
  readonly name: string;
  resolveModel(spec?: ModelSpec): Promise<ModelRef | undefined> | ModelRef | undefined;
  generateText(request: GenerateRequest): Promise<GenerateResult>;
  createSession(request: CreateAgentSessionRequest): Promise<{ sessionID: string }>;
  promptSession(request: PromptSessionRequest): Promise<void>;
  waitSession(sessionID: string, signal?: AbortSignal): Promise<void>;
  readSessionResult(sessionID: string): Promise<HostAgentResult>;
  /** Optional live chat transcript of the session (messages, reasoning, tool calls). */
  readSessionTranscript?(sessionID: string, options?: { active?: boolean }): Promise<AgentTranscript>;
  deleteSession?(sessionID: string): Promise<void>;
}

/** Parse "provider/model" or "provider/model#variant" into a ModelRef. */
export function parseModelSpec(spec: string): ModelRef {
  const trimmed = spec.trim();
  if (!trimmed) throw new ConfigurationError("Model specification must not be empty.");
  const hashIndex = trimmed.indexOf("#");
  const main = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const variant = hashIndex >= 0 ? trimmed.slice(hashIndex + 1).trim() || undefined : undefined;
  const slashIndex = main.indexOf("/");
  if (slashIndex <= 0 || slashIndex === main.length - 1) {
    throw new ConfigurationError(`Invalid model specification "${spec}". Use "provider/model" or "provider/model#variant".`);
  }
  const providerID = main.slice(0, slashIndex).trim();
  const id = main.slice(slashIndex + 1).trim();
  const ref: ModelRef = { providerID, id };
  if (variant && variant !== "default") ref.variant = variant;
  return ref;
}

export function modelRefToString(model: ModelRef | undefined): string | undefined {
  if (!model) return undefined;
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`;
}

export function normalizeModelSpec(spec: ModelSpec | undefined): ModelRef | undefined {
  if (spec === undefined || spec === null) return undefined;
  if (typeof spec === "string") return parseModelSpec(spec);
  if (typeof spec === "object" && typeof spec.providerID === "string" && typeof spec.id === "string") {
    const ref: ModelRef = { providerID: spec.providerID, id: spec.id };
    if (typeof spec.variant === "string" && spec.variant && spec.variant !== "default") ref.variant = spec.variant;
    return ref;
  }
  throw new ConfigurationError("Model must be a \"provider/model\" string or a { providerID, id } object.");
}
