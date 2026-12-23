import type { AgentUsage, HostPermissionRule, ModelRef, ModelSpec } from "../host/types.js";
import type { LifecycleContext } from "../integrations/lifecycle.js";

export interface RunInfo {
  id: string;
  workflow: string;
  input: unknown;
  metadata?: Record<string, unknown>;
}

/** Options controlling durable retries and per-attempt timeout for a step. */
export interface RetryOptions {
  /** Additional attempts after the first one. Default 0. */
  retries?: number;
  /** Base delay before the first retry (ms). Default 200. */
  retryDelayMs?: number;
  /** Multiplier applied per retry. Default 2. */
  backoffFactor?: number;
  /** Maximum delay between retries (ms). Default 30000. */
  maxRetryDelayMs?: number;
  /** Abort an individual attempt after this many ms. */
  timeoutMs?: number;
}

/** Context passed to a durable step function. */
export interface StepContext<P = unknown> {
  readonly runId: string;
  readonly seq: number;
  readonly name: string;
  readonly attempt: number;
  readonly signal: AbortSignal;
  /** Progress saved by an earlier attempt via checkpoint(), if any. */
  readonly progress?: P;
  /**
   * Persist arbitrary JSON progress for this operation immediately. If the
   * worker crashes afterwards, the next attempt receives this value as
   * `progress` instead of starting from scratch.
   */
  checkpoint(progress: P): Promise<void>;
}

export type StepHandler<T, P = unknown> = (context: StepContext<P>) => T | Promise<T>;

export interface GenerateOptions {
  prompt: string;
  /** Prepended to prompt on a new line when provided. */
  system?: string;
  /** "provider/model" or ModelRef. Defaults to the host default model. */
  model?: ModelSpec;
  /** Operation name shown in the UI (default "generate"). */
  stepName?: string;
  retries?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

export interface GenerateResult {
  text: string;
  /** Resolved model reference string (e.g. "opencode-go/deepseek-v4.1-flash"). */
  model?: string;
  modelRef?: ModelRef;
  usage?: AgentUsage;
}

export interface AgentOptions {
  prompt: string;
  /** OpenCode agent id (default "general"). */
  agent?: string;
  /** "provider/model" or ModelRef. Defaults to the host default model. */
  model?: ModelSpec;
  /** Child session title (default derived from run + step). */
  title?: string;
  /** Optional permission rules applied to the child session. */
  permissions?: HostPermissionRule[];
  /** Operation name shown in the UI (default "agent"). */
  stepName?: string;
  retries?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

export interface AgentResult {
  text: string;
  sessionID: string;
  agent?: string;
  model?: string;
  messageID?: string;
  usage?: AgentUsage;
}

export interface SignalOptions {
  /** Human-readable note shown while waiting (UI can display it). */
  description?: string;
}

/**
 * The durable API available to workflow handlers. Every method that performs
 * I/O or waits (step, generate, agent, sleep, signal) is journaled and safely
 * memoized on replay.
 */
export interface WorkflowContext {
  readonly run: RunInfo;
  readonly cancelled: boolean;
  step<T, P = unknown>(name: string, handler: StepHandler<T, P>, options?: RetryOptions): Promise<T>;
  generate(options: GenerateOptions | string): Promise<GenerateResult>;
  agent(options: AgentOptions | string): Promise<AgentResult>;
  /** Durable timer. Accepts milliseconds relative to now or an absolute Date. Resolves with the wake timestamp. */
  sleep(msOrDate: number | Date): Promise<number>;
  /** Wait for a named signal delivered via UI, API, CLI or tool. */
  signal<T = unknown>(name: string, options?: SignalOptions): Promise<T>;
  /** Append a durable, deduplicated log event to the run timeline. */
  log(message: string, data?: unknown): void;
  throwIfCancelled(): void;
  /**
   * Integration with the opencode-lifecycle plugin. `list`/`get` read its
   * artifacts; `start`/`wait` are durable operations (checkpointed session/run
   * ids and poll progress). Starting requires opencode-lifecycle >= 0.3.0.
   */
  readonly lifecycle: LifecycleContext;
}

export type WorkflowHandler<TInput = any, TOutput = any> = (
  context: WorkflowContext,
  input: TInput,
) => TOutput | Promise<TOutput>;

export interface WorkflowDefinition<TInput = any, TOutput = any> {
  name: string;
  description?: string;
  inputExample?: TInput;
  builtIn?: boolean;
  /** Source file path for user-defined workflows. */
  source?: string;
  handler: WorkflowHandler<TInput, TOutput>;
}

export function defineWorkflow<TInput = any, TOutput = any>(definition: {
  name: string;
  description?: string;
  inputExample?: TInput;
  handler: (context: WorkflowContext, input: TInput) => TOutput | Promise<TOutput>;
}): WorkflowDefinition<TInput, TOutput> {
  return {
    name: definition.name,
    description: definition.description,
    inputExample: definition.inputExample,
    handler: definition.handler,
  };
}

export function isWorkflowDefinition(value: unknown): value is WorkflowDefinition {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.name === "string" && typeof candidate.handler === "function";
}

export interface PublicWorkflowInfo {
  name: string;
  description?: string;
  inputExample?: unknown;
  builtIn: boolean;
  source?: string;
}
