import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempProject } from "./helpers.js";

export interface FakeOpenCodeOptions {
  directory?: string;
  options?: Record<string, unknown>;
  /** Optional override for the fake lifecycle RPC start handler. */
  rpcStart?: (input: any, callIndex: number) => any | Promise<any>;
}

interface FakeSession {
  id: string;
  request: any;
  prompts: Array<{ sessionID: string; id: string; text: string; delivery: string }>;
}

/** In-memory OpenCode V2 plugin context for plugin/CLI integration tests. */
export function makeFakeOpenCode(opts: FakeOpenCodeOptions = {}) {
  const directory = opts.directory ?? tempProject("opencode-durflow-plugin-");
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const disposals: string[] = [];
  const generateCalls: any[] = [];
  const createSessionCalls: any[] = [];
  const promptCalls: any[] = [];
  const waitCalls: any[] = [];
  const contextCalls: any[] = [];
  const removeCalls: any[] = [];
  const sessionPrompts: Array<{ sessionID: string; text: string; delivery?: string }> = [];
  const sessions = new Map<string, FakeSession>();
  const rpcCalls: Array<{ definitionId: string; method: string; input: any }> = [];
  let sessionCounter = 0;
  let lifecycleRpcCounter = 0;

  const ctx: any = {
    app: { version: "2.6.7" },
    location: { directory, project: { id: "proj_test", directory, canonical: directory } },
    options: opts.options ?? {},
    model: {
      default: async () => ({
        location: { directory },
        data: { providerID: "opencode-go", id: "deepseek-v4.1-flash", modelID: "deepseek-v4.1-flash" },
      }),
      list: async () => [],
    },
    experimental: {
      generate: {
        text: async (input: any) => {
          generateCalls.push(input);
          return { text: `Generated: ${input.prompt}` };
        },
      },
    },
    rpc: Object.assign(
      (definition: any) => ({
        start: async (input: any) => {
          rpcCalls.push({ definitionId: definition?.id, method: "start", input });
          lifecycleRpcCounter += 1;
          if (opts.rpcStart) return opts.rpcStart(input, lifecycleRpcCounter);
          const runId = `lc_fake_${lifecycleRpcCounter}`;
          const runDir = join(directory, ".opencode", "lifecycle", "runs", runId);
          mkdirSync(runDir, { recursive: true });
          const nowIso = new Date().toISOString();
          const state = {
            version: 1,
            id: runId,
            title: input.title ?? `Lifecycle: ${String(input.goal).slice(0, 40)}`,
            goal: input.goal,
            target: input.target ?? "released",
            autonomy: input.autonomy ?? "autopilot",
            status: "active",
            phase: "plan",
            directory,
            sessionID: input.sessionID,
            createdAt: nowIso,
            updatedAt: nowIso,
            tasks: [{ id: "t1", title: "Plan the work", status: "todo" }],
            criteria: [{ id: "c1", text: "Done", status: "open" }],
            evidence: [],
            findings: [],
            decisions: [],
            transitions: [],
          };
          writeFileSync(join(runDir, "state.json"), JSON.stringify(state, null, 2), "utf8");
          writeFileSync(join(runDir, "plan.md"), `# Plan for ${runId}\n\n${input.goal}\n`, "utf8");
          return { ok: true, existing: false, run: state, message: `Started lifecycle run ${runId}` };
        },
      }),
      { register: async () => ({ dispose: async () => undefined }) },
    ),
    session: {
      create: async (input: any) => {
        createSessionCalls.push(input);
        sessionCounter += 1;
        const id = `ses_fake_${String(sessionCounter).padStart(3, "0")}`;
        sessions.set(id, { id, request: input, prompts: [] });
        return { id, projectID: "proj_test", agent: input.agent, model: input.model, location: input.location };
      },
      prompt: async (input: any) => {
        promptCalls.push(input);
        const session = sessions.get(input.sessionID);
        if (session) {
          if (!session.prompts.some((p) => p.id === input.id)) {
            session.prompts.push({ sessionID: input.sessionID, id: input.id, text: input.text, delivery: input.delivery });
          }
        } else {
          sessionPrompts.push({ sessionID: input.sessionID, text: input.text, delivery: input.delivery });
        }
        return { id: input.id ?? "msg_user", type: "user" };
      },
      wait: async (input: any) => {
        waitCalls.push(input);
      },
      context: async (input: any) => {
        contextCalls.push(input);
        const session = sessions.get(input.sessionID);
        const lastPrompt = session?.prompts[session.prompts.length - 1]?.text ?? "";
        return [
          { type: "user", id: "msg_user", text: lastPrompt },
          {
            type: "assistant",
            id: `msg_reply_${input.sessionID}`,
            agent: session?.request?.agent ?? "general",
            model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "default" },
            tokens: { input: 50, output: 12, reasoning: 2 },
            cost: 0.0005,
            content: [
              { type: "reasoning", text: "fake reasoning" },
              { type: "text", text: `Fake agent reply: ${lastPrompt}` },
            ],
          },
        ];
      },
      remove: async (input: any) => {
        removeCalls.push(input);
        sessions.delete(input.sessionID);
      },
    },
    tool: {
      transform: async (callback: (editor: any) => void) => {
        const editor = {
          add: (definition: any) => tools.set(definition.name, definition),
          update: () => undefined,
          remove: (id: string) => tools.delete(id),
          list: () => Array.from(tools.values()),
          get: (id: string) => tools.get(id),
          namespace: () => undefined,
        };
        callback(editor);
        return {
          dispose: async () => {
            disposals.push("tool");
            tools.clear();
          },
        };
      },
    },
    command: {
      transform: async (callback: (editor: any) => void) => {
        const editor = { add: (definition: any) => commands.set(definition.name, definition) };
        callback(editor);
        return {
          dispose: async () => {
            disposals.push("command");
            commands.clear();
          },
        };
      },
    },
  };

  return {
    ctx,
    directory,
    tools,
    commands,
    disposals,
    generateCalls,
    createSessionCalls,
    promptCalls,
    waitCalls,
    contextCalls,
    removeCalls,
    sessionPrompts,
    sessions,
    rpcCalls,
    /** Start a real API server inside a temp project before setup if desired. */
    ensureProjectDir: () => mkdirSync(join(directory, ".opencode"), { recursive: true }),
  };
}
