import type { AgentUsage, HostAgentResult, ModelRef } from "./types.js";
import { modelRefToString } from "./types.js";

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Normalize whatever ctx.session.context() returns into an array of message entries. */
export function extractMessages(raw: unknown): Array<Record<string, any>> {
  if (Array.isArray(raw)) return raw.filter(isRecord);
  if (isRecord(raw)) {
    if (Array.isArray(raw.data)) return raw.data.filter(isRecord);
    if (Array.isArray(raw.messages)) return raw.messages.filter(isRecord);
    if (Array.isArray(raw.items)) return raw.items.filter(isRecord);
    if (isRecord(raw.data)) {
      if (Array.isArray(raw.data.messages)) return raw.data.messages.filter(isRecord);
      if (Array.isArray(raw.data.items)) return raw.data.items.filter(isRecord);
    }
  }
  return [];
}

function entryRole(entry: Record<string, any>): string | undefined {
  if (typeof entry.type === "string") return entry.type;
  if (typeof entry.role === "string") return entry.role;
  return undefined;
}

export function extractAssistantText(entry: Record<string, any>): string {
  if (typeof entry.text === "string" && entry.text.trim()) return entry.text;
  if (typeof entry.content === "string") return entry.content;
  if (Array.isArray(entry.content)) {
    const parts: string[] = [];
    for (const part of entry.content) {
      if (!isRecord(part)) continue;
      if (part.type === "text" && typeof part.text === "string") parts.push(part.text.trim());
      else if (typeof part.text === "string" && part.type === undefined) parts.push(part.text.trim());
    }
    return parts.filter(Boolean).join("\n");
  }
  if (Array.isArray(entry.parts)) {
    const parts: string[] = [];
    for (const part of entry.parts) {
      if (!isRecord(part)) continue;
      if (part.type === "text" && typeof part.text === "string") parts.push(part.text.trim());
    }
    return parts.filter(Boolean).join("\n");
  }
  return "";
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractUsage(entry: Record<string, any>): AgentUsage | undefined {
  const usage: AgentUsage = {};
  const tokens = isRecord(entry.tokens) ? entry.tokens : undefined;
  if (tokens) {
    const input = numberOrUndefined(tokens.input);
    const output = numberOrUndefined(tokens.output);
    const reasoning = numberOrUndefined(tokens.reasoning);
    if (input !== undefined) usage.inputTokens = input;
    if (output !== undefined) usage.outputTokens = output;
    if (reasoning !== undefined) usage.reasoningTokens = reasoning;
  }
  const cost = numberOrUndefined(entry.cost);
  if (cost !== undefined) usage.cost = cost;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

/**
 * Extract the final agent response from an OpenCode session context.
 * Picks the newest assistant entry that has non-empty text (ignoring
 * reasoning/tool-only entries) and collects usage metadata when present.
 */
export function extractFinalAssistant(raw: unknown, sessionID: string): HostAgentResult {
  const messages = extractMessages(raw);
  let fallbackEntry: Record<string, any> | undefined;
  let chosen: { entry: Record<string, any>; text: string } | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index];
    if (entryRole(entry) !== "assistant") continue;
    if (!fallbackEntry) fallbackEntry = entry;
    const text = extractAssistantText(entry).trim();
    if (text) {
      chosen = { entry, text };
      break;
    }
  }
  if (!chosen) {
    if (!fallbackEntry) {
      throw new Error(`Session ${sessionID} produced no assistant response.`);
    }
    chosen = { entry: fallbackEntry, text: "" };
  }
  const entry = chosen.entry;
  const result: HostAgentResult = {
    text: chosen.text,
    sessionID,
  };
  if (typeof entry.id === "string") result.messageID = entry.id;
  if (typeof entry.agent === "string") result.agent = entry.agent;
  if (isRecord(entry.model) && typeof entry.model.providerID === "string" && typeof entry.model.id === "string") {
    const ref: ModelRef = { providerID: entry.model.providerID, id: entry.model.id };
    if (typeof entry.model.variant === "string" && entry.model.variant !== "default") ref.variant = entry.model.variant;
    const asString = modelRefToString(ref);
    if (asString) result.model = asString;
  }
  const usage = extractUsage(entry);
  if (usage) result.usage = usage;
  return result;
}

/** Normalize ctx.model.default() (possibly wrapped in { location, data }) to a ModelRef. */
export function normalizeDefaultModel(raw: unknown): ModelRef | undefined {
  if (!isRecord(raw)) return undefined;
  const info = isRecord(raw.data) ? raw.data : raw;
  if (typeof info.providerID !== "string" || !info.providerID) return undefined;
  const modelID =
    (typeof info.modelID === "string" && info.modelID) ||
    (typeof info.id === "string" && info.id) ||
    (typeof info.model === "string" && info.model) ||
    undefined;
  if (!modelID) return undefined;
  const ref: ModelRef = { providerID: info.providerID, id: modelID };
  if (typeof info.variant === "string" && info.variant && info.variant !== "default") ref.variant = info.variant;
  return ref;
}
