import type { SerializedError } from "./errors.js";

export type RunStatus = "pending" | "running" | "waiting" | "completed" | "failed" | "cancelled";
export type OperationKind = "step" | "sleep" | "signal" | "generate" | "agent" | "lifecycle";
export type OperationStatus = "running" | "completed" | "failed";

export type WaitingFor =
  | { kind: "signal"; name: string; description?: string }
  | { kind: "timer"; dueAt: number; seq: number };

export interface RunRecord {
  id: string;
  workflow: string;
  input: unknown;
  status: RunStatus;
  output?: unknown;
  error?: SerializedError;
  waitingFor?: WaitingFor | null;
  cancelRequested: boolean;
  currentSeq: number;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  leaseOwner?: string;
  leaseExpiresAt?: number;
}

export interface OperationRecord {
  runId: string;
  seq: number;
  kind: OperationKind;
  name: string;
  status: OperationStatus;
  attempts: number;
  result?: unknown;
  error?: SerializedError;
  progress?: unknown;
  wakeAt?: number;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
}

export interface SignalRecord {
  id: number;
  runId: string;
  name: string;
  payload: unknown;
  consumedSeq?: number;
  createdAt: number;
  consumedAt?: number;
}

export interface EventRecord {
  id: number;
  runId: string;
  type: string;
  data?: unknown;
  key?: string;
  createdAt: number;
}

export interface RunCounts {
  total: number;
  pending: number;
  running: number;
  waiting: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export type Clock = () => number;
