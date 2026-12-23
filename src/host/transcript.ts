import { extractMessages } from "./extract.js";
import { modelRefToString } from "./types.js";

/**
 * Pure normalization of OpenCode session contexts into a bounded, portable
 * "chat log" transcript for the dashboard, API, CLI and tool. No I/O here.
 */

export const MAX_TRANSCRIPT_MESSAGES = 200;
export const MAX_TRANSCRIPT_PART_CHARS = 12_000;
export const MAX_TRANSCRIPT_CHARS = 600_000;

export type TranscriptRole = "user" | "assistant" | "synthetic" | "system";

export interface TranscriptTextPart {
  type: "text";
  text: string;
  truncated?: boolean;
}

export interface TranscriptReasoningPart {
  type: "reasoning";
  text: string;
  truncated?: boolean;
  createdAt?: number;
  completedAt?: number;
}

export interface TranscriptToolPart {
  type: "tool";
  id: string;
  name: string;
  status: string;
  input?: unknown;
  output?: string;
  outputTruncated?: boolean;
  error?: string;
  title?: string;
  startedAt?: number;
  ranAt?: number;
  completedAt?: number;
  durationMs?: number;
}

export type TranscriptPart = TranscriptTextPart | TranscriptReasoningPart | TranscriptToolPart;

export interface TranscriptTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface TranscriptMessage {
  id: string;
  role: TranscriptRole;
  /** Original OpenCode entry type (user, assistant, synthetic, system, …). */
  rawType?: string;
  label?: string;
  agent?: string;
  model?: string;
  createdAt?: number;
  firstTokenAt?: number;
  streamedAt?: number;
  completedAt?: number;
  finish?: string;
  error?: string;
  cost?: number;
  tokens?: TranscriptTokens;
  parts: TranscriptPart[];
}

export interface AgentTranscript {
  sessionID: string;
  status: "running" | "idle" | "error";
  updatedAt: number;
  messages: TranscriptMessage[];
  totalMessages: number;
  truncated: boolean;
}

export interface StoredTranscript {
  runId: string;
  seq: number;
  sessionID: string;
  status: string;
  data: AgentTranscript;
  updatedAt: number;
}

export interface NormalizeTranscriptOptions {
  /** Force status "running" while the caller knows the session/step is active. */
  active?: boolean;
  maxMessages?: number;
  maxPartChars?: number;
  maxChars?: number;
  now?: number;
}

export interface FormatTranscriptOptions {
  /** Maximum number of latest messages to render (default 40; 0 = all). */
  limit?: number;
  /** Maximum characters of text (default 12000). */
  maxChars?: number;
  includeReasoning?: boolean;
  includeTools?: boolean;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, Math.max(0, maxChars - 24))}… [truncated ${text.length - maxChars} chars]`, truncated: true };
}

function capValue(value: unknown, maxChars: number, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return truncateText(value, maxChars).text;
  if (typeof value !== "object") return value;
  if (seen.has(value as object)) return "[circular]";
  if (depth > 3) return "[max depth]";
  seen.add(value as object);
  if (Array.isArray(value)) {
    const maxItems = 60;
    const items = value.slice(0, maxItems).map((item) => capValue(item, maxChars, depth + 1, seen));
    if (value.length > maxItems) items.push(`… [${value.length - maxItems} more items]`);
    return items;
  }
  const output: Record<string, unknown> = {};
  const keys = Object.keys(value as Record<string, unknown>);
  const maxKeys = 80;
  for (const key of keys.slice(0, maxKeys)) {
    output[key] = capValue((value as Record<string, unknown>)[key], maxChars, depth + 1, seen);
  }
  if (keys.length > maxKeys) output["…"] = `[${keys.length - maxKeys} more keys]`;
  return output;
}

function formatError(error: unknown, maxChars: number): string | undefined {
  if (error === undefined || error === null) return undefined;
  if (typeof error === "string") return truncateText(error, maxChars).text;
  if (isRecord(error)) {
    const message = typeof error.message === "string" && error.message ? error.message : undefined;
    const name = typeof error.name === "string" && error.name ? error.name : undefined;
    const code = typeof error.code === "string" && error.code ? error.code : undefined;
    if (message || name || code) {
      const prefix = name && name !== "Error" ? `${name}: ` : "";
      const suffix = code ? ` [${code}]` : "";
      return truncateText(`${prefix}${message ?? "error"}${suffix}`, maxChars).text;
    }
    try {
      return truncateText(JSON.stringify(error), maxChars).text;
    } catch {
      return truncateText(String(error), maxChars).text;
    }
  }
  return truncateText(String(error), maxChars).text;
}

function normalizeModel(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (isRecord(value) && typeof value.providerID === "string" && typeof value.id === "string") {
    const ref = { providerID: value.providerID, id: value.id, ...(typeof value.variant === "string" ? { variant: value.variant } : {}) };
    return modelRefToString(ref);
  }
  return undefined;
}

function normalizeTokens(value: unknown): TranscriptTokens | undefined {
  if (!isRecord(value)) return undefined;
  const tokens: TranscriptTokens = {};
  const input = numberOrUndefined(value.input);
  const output = numberOrUndefined(value.output);
  const reasoning = numberOrUndefined(value.reasoning);
  if (input !== undefined) tokens.input = input;
  if (output !== undefined) tokens.output = output;
  if (reasoning !== undefined) tokens.reasoning = reasoning;
  if (isRecord(value.cache)) {
    const cacheRead = numberOrUndefined(value.cache.read);
    const cacheWrite = numberOrUndefined(value.cache.write);
    if (cacheRead !== undefined) tokens.cacheRead = cacheRead;
    if (cacheWrite !== undefined) tokens.cacheWrite = cacheWrite;
  }
  return Object.keys(tokens).length ? tokens : undefined;
}

function toolOutput(state: Record<string, any>, maxChars: number): { output?: string; truncated?: boolean } {
  const pieces: string[] = [];
  if (typeof state.output === "string" && state.output) pieces.push(state.output);
  if (Array.isArray(state.content)) {
    for (const item of state.content) {
      if (typeof item === "string") {
        pieces.push(item);
      } else if (isRecord(item)) {
        if (item.type === "text" && typeof item.text === "string") pieces.push(item.text);
        else if (item.type === "file" && typeof item.uri === "string") pieces.push(`[file] ${item.uri}`);
        else if (typeof item.text === "string") pieces.push(item.text);
      }
    }
  }
  if (pieces.length === 0) return {};
  const capped = truncateText(pieces.join("\n"), maxChars);
  return { output: capped.text, truncated: capped.truncated };
}

function normalizeToolPart(part: Record<string, any>, index: number, maxChars: number): TranscriptToolPart {
  const state = isRecord(part.state) ? part.state : {};
  const rawStatus = typeof state.status === "string" ? state.status : state.error ? "error" : state.content ? "completed" : state.input !== undefined ? "running" : "pending";
  const status = rawStatus === "streaming" ? "streaming" : rawStatus === "running" ? "running" : rawStatus === "completed" ? "completed" : rawStatus === "error" ? "error" : rawStatus;
  const time = isRecord(part.time) ? part.time : {};
  const createdAt = numberOrUndefined(time.created) ?? numberOrUndefined(state.time?.created);
  const ranAt = numberOrUndefined(time.ran);
  const completedAt = numberOrUndefined(time.completed) ?? numberOrUndefined(state.time?.completed);
  const output = toolOutput(state, maxChars);
  const tool: TranscriptToolPart = {
    type: "tool",
    id: typeof part.id === "string" ? part.id : typeof part.callID === "string" ? part.callID : `tool_${index}`,
    name: typeof part.name === "string" && part.name ? part.name : typeof part.tool === "string" ? part.tool : "tool",
    status,
  };
  const input = state.input !== undefined ? state.input : part.input;
  if (input !== undefined) tool.input = capValue(input, maxChars);
  if (output.output !== undefined) tool.output = output.output;
  if (output.truncated) tool.outputTruncated = true;
  const error = formatError(state.error, maxChars);
  if (error) tool.error = error;
  if (typeof state.title === "string" && state.title) tool.title = state.title;
  else if (typeof state.metadata?.title === "string" && state.metadata.title) tool.title = state.metadata.title;
  if (createdAt !== undefined) tool.startedAt = createdAt;
  if (ranAt !== undefined) tool.ranAt = ranAt;
  if (completedAt !== undefined) tool.completedAt = completedAt;
  if (createdAt !== undefined && completedAt !== undefined && completedAt >= createdAt) tool.durationMs = completedAt - createdAt;
  return tool;
}

function normalizeAssistantParts(entry: Record<string, any>, maxChars: number): TranscriptPart[] {
  const parts: TranscriptPart[] = [];
  const rawParts = Array.isArray(entry.content) ? entry.content : Array.isArray(entry.parts) ? entry.parts : [];
  for (let index = 0; index < rawParts.length; index += 1) {
    const part = rawParts[index];
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string") {
      if (!part.text) continue;
      const capped = truncateText(part.text, maxChars);
      const output: TranscriptTextPart = { type: "text", text: capped.text };
      if (capped.truncated) output.truncated = true;
      parts.push(output);
    } else if (part.type === "reasoning" && typeof part.text === "string") {
      if (!part.text) continue;
      const capped = truncateText(part.text, maxChars);
      const output: TranscriptReasoningPart = { type: "reasoning", text: capped.text };
      if (capped.truncated) output.truncated = true;
      if (isRecord(part.time)) {
        const partCreated = numberOrUndefined(part.time.created);
        const partCompleted = numberOrUndefined(part.time.completed);
        if (partCreated !== undefined) output.createdAt = partCreated;
        if (partCompleted !== undefined) output.completedAt = partCompleted;
      }
      parts.push(output);
    } else if (part.type === "tool") {
      parts.push(normalizeToolPart(part, index, maxChars));
    } else if (typeof part.text === "string" && part.text) {
      const capped = truncateText(part.text, maxChars);
      const output: TranscriptTextPart = { type: "text", text: capped.text };
      if (capped.truncated) output.truncated = true;
      parts.push(output);
    }
  }
  return parts;
}

function deriveTranscriptStatus(messages: TranscriptMessage[], active: boolean | undefined): AgentTranscript["status"] {
  if (active === true) return "running";
  if (active === false) return messages.some((message) => message.role === "assistant" && message.error) ? "error" : "idle";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "assistant") continue;
    if (message.error) return "error";
    if (message.completedAt === undefined && !message.finish) return "running";
    return "idle";
  }
  const last = messages[messages.length - 1];
  if (last && (last.role === "user" || last.role === "synthetic")) return "running";
  return "idle";
}

/**
 * Normalize raw `ctx.session.context(...)` output into a bounded transcript.
 * Handles user/assistant/synthetic/system entries, text/reasoning/tool parts,
 * tool state transitions, errors, usage and timestamps.
 */
export function normalizeTranscript(raw: unknown, sessionID: string, options: NormalizeTranscriptOptions = {}): AgentTranscript {
  const maxPartChars = Math.max(200, Math.trunc(options.maxPartChars ?? MAX_TRANSCRIPT_PART_CHARS));
  const maxMessages = Math.max(1, Math.trunc(options.maxMessages ?? MAX_TRANSCRIPT_MESSAGES));
  const maxChars = Math.max(2000, Math.trunc(options.maxChars ?? MAX_TRANSCRIPT_CHARS));
  const entries = extractMessages(raw);
  const messages: TranscriptMessage[] = [];
  let totalMessages = messages.length;
  let entryIndex = 0;

  for (const entry of entries) {
    entryIndex += 1;
    const rawType = typeof entry.type === "string" ? entry.type : typeof entry.role === "string" ? entry.role : "unknown";
    const time = isRecord(entry.time) ? entry.time : {};
    const createdAt = numberOrUndefined(time.created);
    const id = typeof entry.id === "string" && entry.id ? entry.id : `msg_${entryIndex}`;
    let message: TranscriptMessage | undefined;

    if (rawType === "user") {
      const text = typeof entry.text === "string" ? entry.text : typeof entry.content === "string" ? entry.content : "";
      const parts: TranscriptPart[] = [];
      if (text) {
        const capped = truncateText(text, maxPartChars);
        const part: TranscriptTextPart = { type: "text", text: capped.text };
        if (capped.truncated) part.truncated = true;
        parts.push(part);
      }
      const files = Array.isArray(entry.files) ? entry.files.length : 0;
      if (files > 0) parts.push({ type: "text", text: `[${files} file attachment(s)]` });
      if (parts.length) message = { id, role: "user", rawType, createdAt, parts };
    } else if (rawType === "assistant") {
      const parts = normalizeAssistantParts(entry, maxPartChars);
      const error = formatError(entry.error, maxPartChars);
      if (!parts.length && !error) continue;
      message = { id, role: "assistant", rawType, createdAt, parts };
      const agent = typeof entry.agent === "string" ? entry.agent : undefined;
      if (agent) message.agent = agent;
      const model = normalizeModel(entry.model);
      if (model) message.model = model;
      const firstTokenAt = numberOrUndefined(time.firstToken);
      const streamedAt = numberOrUndefined(time.streamed);
      const completedAt = numberOrUndefined(time.completed);
      if (firstTokenAt !== undefined) message.firstTokenAt = firstTokenAt;
      if (streamedAt !== undefined) message.streamedAt = streamedAt;
      if (completedAt !== undefined) message.completedAt = completedAt;
      if (typeof entry.finish === "string" && entry.finish) message.finish = entry.finish;
      if (error) message.error = error;
      const cost = numberOrUndefined(entry.cost);
      if (cost !== undefined) message.cost = cost;
      const tokens = normalizeTokens(entry.tokens);
      if (tokens) message.tokens = tokens;
    } else if (rawType === "synthetic") {
      const text = typeof entry.text === "string" ? entry.text : "";
      if (!text) continue;
      const capped = truncateText(text, maxPartChars);
      const part: TranscriptTextPart = { type: "text", text: capped.text };
      if (capped.truncated) part.truncated = true;
      message = { id, role: "synthetic", rawType, createdAt, parts: [part] };
      if (typeof entry.description === "string" && entry.description) message.label = entry.description;
    } else if (rawType === "compaction") {
      const text = typeof entry.summary === "string" ? entry.summary : typeof entry.text === "string" ? entry.text : "";
      if (!text) continue;
      const capped = truncateText(text, maxPartChars);
      message = { id, role: "system", rawType, label: "Compaction", createdAt, parts: [{ type: "text", text: capped.text }] };
    }
    if (message) messages.push(message);
  }

  totalMessages = messages.length;
  let truncated = false;
  if (messages.length > maxMessages) {
    messages.splice(0, messages.length - maxMessages);
    truncated = true;
  }
  // Bound the serialized size by dropping oldest messages if needed.
  const sizeOf = () => {
    try {
      return JSON.stringify(messages).length;
    } catch {
      return 0;
    }
  };
  while (messages.length > 1 && sizeOf() > maxChars) {
    messages.shift();
    truncated = true;
  }

  return {
    sessionID,
    status: deriveTranscriptStatus(messages, options.active),
    updatedAt: typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now(),
    messages,
    totalMessages,
    truncated,
  };
}

function clockLabel(ts: unknown): string {
  const value = typeof ts === "number" && Number.isFinite(ts) ? ts : undefined;
  if (value === undefined) return "";
  try {
    return new Date(value).toISOString().slice(11, 19);
  } catch {
    return "";
  }
}

function indentBlock(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

function compactJson(value: unknown, maxChars = 500): string {
  if (value === undefined) return "";
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
  } catch {
    return String(value);
  }
}

/**
 * Format a transcript as readable text with roles, thinking blocks, tool calls
 * and outputs. Keeps the latest messages within maxChars (tail preserved).
 */
export function formatTranscriptText(
  transcript: AgentTranscript,
  options: FormatTranscriptOptions = {},
): string {
  const includeReasoning = options.includeReasoning !== false;
  const includeTools = options.includeTools !== false;
  const limit = options.limit === 0 ? 0 : Math.max(1, Math.trunc(options.limit ?? 40));
  const maxChars = Math.max(300, Math.trunc(options.maxChars ?? 12_000));
  const messages = limit > 0 && transcript.messages.length > limit ? transcript.messages.slice(-limit) : transcript.messages;
  const blocks: string[] = [];
  for (const message of messages) {
    const time = clockLabel(message.createdAt);
    const headerBits: string[] = [];
    if (time) headerBits.push(time);
    if (message.role === "assistant") {
      if (message.agent) headerBits.push(`agent ${message.agent}`);
      if (message.model) headerBits.push(message.model);
    } else if (message.label) {
      headerBits.push(message.label);
    }
    const header = `[${message.role}${headerBits.length ? ` ${headerBits.join(" · ")}` : ""}]`;
    const lines: string[] = [header];
    const visibleParts = message.parts.filter((part) => {
      if (part.type === "reasoning" && !includeReasoning) return false;
      if (part.type === "tool" && !includeTools) return false;
      return true;
    });
    if (visibleParts.length === 0 && message.error) lines.push(`  ! ${message.error}`);
    for (const part of visibleParts) {
      if (part.type === "text") {
        const text = part.text.trimEnd();
        for (const line of text.split("\n")) lines.push(`  ${line}`);
      } else if (part.type === "reasoning") {
        const text = part.text.trimEnd();
        for (const line of text.split("\n")) lines.push(`  [thinking] ${line}`);
      } else if (part.type === "tool") {
        const inputPreview = part.input !== undefined ? ` input=${compactJson(part.input, 420)}` : "";
        lines.push(`  [tool ${part.name} · ${part.status}${part.durationMs !== undefined ? ` · ${part.durationMs}ms` : ""}]${inputPreview}`);
        if (part.error) lines.push(`    ! ${part.error.split("\n").join("\n    ! ")}`);
        if (part.output) {
          const outputLines = part.output.split("\n").slice(0, 12);
          lines.push(indentBlock(outputLines.join("\n"), "    > "));
          if (part.output.split("\n").length > outputLines.length || part.outputTruncated) lines.push("    > … output truncated");
        }
      }
    }
    if (message.error && visibleParts.length) lines.push(`  ! ${message.error}`);
    const footerBits: string[] = [];
    if (message.finish) footerBits.push(`finish=${message.finish}`);
    if (message.tokens?.input !== undefined || message.tokens?.output !== undefined) {
      footerBits.push(`tokens in=${message.tokens?.input ?? 0} out=${message.tokens?.output ?? 0}`);
    }
    if (message.cost) footerBits.push(`cost=${message.cost}`);
    if (footerBits.length) lines.push(`  (${footerBits.join(" · ")})`);
    blocks.push(lines.join("\n"));
  }

  const omittedBefore = limit > 0 && transcript.messages.length > limit ? transcript.messages.length - limit : 0;
  let result = "";
  let omitted = omittedBefore + (transcript.truncated ? 1 : 0);
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const candidate = blocks[index] + (result ? `\n\n${result}` : "");
    if (candidate.length > maxChars) {
      if (!result) {
        result = `… ${candidate.slice(candidate.length - maxChars + 2)}`;
      }
      omitted += index + 1;
      break;
    }
    result = candidate;
  }
  if (!result && blocks.length) result = blocks[blocks.length - 1].slice(0, maxChars);
  if (omitted > 0) result = `… earlier transcript truncated (${omitted} message(s)/chunks omitted)\n\n${result}`;
  return result;
}
