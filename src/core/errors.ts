export class DurflowError extends Error {
  readonly code: string;
  retryable?: boolean;

  constructor(message: string, options: { code?: string; retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? "durflow_error";
    if (options.retryable !== undefined) this.retryable = options.retryable;
  }
}

export class ConfigurationError extends DurflowError {
  constructor(message: string) {
    super(message, { code: "configuration_error" });
  }
}

export class WorkflowNotFoundError extends DurflowError {
  constructor(name: string) {
    super(`Workflow "${name}" is not registered.`, { code: "workflow_not_found" });
  }
}

export class WorkflowValidationError extends DurflowError {
  constructor(message: string) {
    super(message, { code: "workflow_validation_error" });
  }
}

export class RunNotFoundError extends DurflowError {
  constructor(id: string) {
    super(`Run "${id}" was not found.`, { code: "run_not_found" });
  }
}

export class RunConflictError extends DurflowError {
  constructor(message: string) {
    super(message, { code: "run_conflict" });
  }
}

export class InvalidRunStateError extends DurflowError {
  constructor(message: string) {
    super(message, { code: "invalid_run_state" });
  }
}

export class NonDeterminismError extends DurflowError {
  constructor(message: string) {
    super(message, { code: "non_determinism", retryable: false });
  }
}

export class CancelledError extends DurflowError {
  constructor(message = "Run was cancelled.") {
    super(message, { code: "cancelled", retryable: false });
  }
}

/** Internal: the worker is shutting down; the run is released as pending for another worker to resume. */
export class RuntimeStoppedError extends DurflowError {
  constructor(message = "Worker stopped while the run was in flight.") {
    super(message, { code: "runtime_stopped", retryable: true });
  }
}

export class StepTimeoutError extends DurflowError {
  constructor(name: string, timeoutMs: number) {
    super(`Step "${name}" timed out after ${timeoutMs}ms.`, { code: "step_timeout" });
    this.name = "StepTimeoutError";
  }
}

export interface SerializedError {
  name: string;
  message: string;
  code?: string;
  stack?: string;
  retryable?: boolean;
  details?: unknown;
}

export function serializeError(error: unknown): SerializedError {
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    const name = typeof value.name === "string" ? value.name : "Error";
    const message = typeof value.message === "string" ? value.message : String(error);
    const serialized: SerializedError = { name, message };
    if (typeof value.code === "string") serialized.code = value.code;
    if (typeof value.stack === "string") serialized.stack = value.stack;
    if (typeof value.retryable === "boolean") serialized.retryable = value.retryable;
    if (value.details !== undefined) serialized.details = value.details;
    return serialized;
  }
  return { name: "Error", message: String(error) };
}

export function deserializeError(serialized: SerializedError | undefined | null): Error & { code?: string; retryable?: boolean; details?: unknown } {
  const info = serialized ?? { name: "Error", message: "Unknown error" };
  let error: Error;
  switch (info.name) {
    case "CancelledError":
      error = new CancelledError(info.message);
      break;
    case "NonDeterminismError":
      error = new NonDeterminismError(info.message);
      break;
    case "StepTimeoutError":
      error = new DurflowError(info.message, { code: info.code ?? "step_timeout", retryable: info.retryable });
      error.name = "StepTimeoutError";
      break;
    default:
      error = new Error(info.message);
      error.name = info.name || "Error";
  }
  const annotated = error as Error & { code?: string; retryable?: boolean; details?: unknown; stack?: string };
  if (info.code !== undefined) annotated.code = info.code;
  if (info.retryable !== undefined) annotated.retryable = info.retryable;
  if (info.details !== undefined) annotated.details = info.details;
  if (info.stack) annotated.stack = info.stack;
  return annotated;
}

export function isRetryableError(error: unknown): boolean {
  if (error instanceof CancelledError || error instanceof NonDeterminismError) return false;
  if (error && typeof error === "object" && (error as { retryable?: unknown }).retryable === false) return false;
  return true;
}

/** Internal control-flow exception: suspend the workflow until a signal or timer wakes it. */
export class SuspendError extends Error {
  readonly kind: "signal" | "timer";
  /** Signal name for signal suspensions, or step seq string for timers. */
  readonly target: string;
  readonly seq?: number;
  readonly dueAt?: number;
  readonly description?: string;

  constructor(
    kind: "signal" | "timer",
    target: string,
    options: { dueAt?: number; seq?: number; description?: string } = {},
  ) {
    super(`Workflow suspended waiting for ${kind === "signal" ? `signal "${target}"` : `timer until ${options.dueAt}`}`);
    this.name = "SuspendError";
    this.kind = kind;
    this.target = target;
    this.seq = options.seq;
    this.dueAt = options.dueAt;
    this.description = options.description;
  }
}
