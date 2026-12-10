import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AcpObject } from "../agy/AcpConnection";
import type { AgyTurnCommand, AgyTurnSource } from "../agy/AgySource";
import { FakeAcpAgent, FakeAgyProcesses, type FakePrompt } from "../agy/testing/FakeAcpAgent";
import { AgyAcpRunner } from "./AgyAcpRunner";
import type {
    ClaudeRunner,
    RunnerConversation,
    RunnerEvent,
    RunnerInput,
    RunnerOptions,
    ToolUseDecision,
    ToolUseRequest,
} from "./ClaudeRunner";
import { EngineRunner } from "./EngineRunner";
import { FakeRunner } from "./FakeRunner";

const MCP_URL = "http://127.0.0.1:4401/mcp";

/** Source of a fixed `agy` program. */
class FixedAgy implements AgyTurnSource {
    constructor(private readonly model = "") {}

    public async forTurn(): Promise<AgyTurnCommand> {
        return { path: "/opt/agy/agy", model: this.model, env: {} };
    }
}

/** Source that finds no `agy`. */
class MissingAgy implements AgyTurnSource {
    public async forTurn(): Promise<AgyTurnCommand> {
        throw new Error('The Antigravity command "agy" was not found on this computer.');
    }
}

/** Permission handler that records the requests and answers with a fixed decision. */
class RecordingPermissions {
    public readonly requests: ToolUseRequest[] = [];

    constructor(private readonly decision: ToolUseDecision) {}

    public async decide(request: ToolUseRequest): Promise<ToolUseDecision> {
        this.requests.push(request);
        return this.decision;
    }
}

function options(extra: Partial<RunnerOptions> = {}): RunnerOptions {
    return {
        cwd: "/projects/p1",
        systemPromptAppend: "## Penforge rules",
        permissions: new RecordingPermissions({ allow: true }),
        ...extra,
    };
}

async function collect(stream: AsyncIterable<RunnerEvent>): Promise<RunnerEvent[]> {
    const events: RunnerEvent[] = [];
    for await (const event of stream) {
        events.push(event);
    }
    return events;
}

function turn(
    runner: ClaudeRunner,
    conversation: RunnerConversation = { id: "c1" },
    input: RunnerInput = { text: "hi" },
    opts: RunnerOptions = options()
): Promise<RunnerEvent[]> {
    return collect(runner.send(conversation, input, opts));
}

describe("a turn on agy acp", () => {
    test("opens a session with the Penpot MCP server and streams the answer", async () => {
        const processes = new FakeAgyProcesses();
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner, { id: "c1" }, { text: "hi" }, options({ mcpHeaders: { "x-check": "1" } }));
        const messageId = (events[1] as { messageId: string }).messageId;
        assert.deepEqual(events, [
            { kind: "session", sessionId: "agy:s1" },
            { kind: "text", messageId, text: "Hel" },
            { kind: "text", messageId, text: "lo" },
            { kind: "done", messageId, text: "Hello", usage: { inputTokens: 10, outputTokens: 2 } },
        ]);
        assert.deepEqual(processes.started[0].args, ["acp"]);
        assert.equal(processes.started[0].cwd, "/projects/p1");
        const agent = processes.agent;
        assert.deepEqual(agent.messages("session/new"), [
            {
                cwd: "/projects/p1",
                mcpServers: [
                    { type: "http", name: "penpot", url: MCP_URL, headers: [{ name: "x-check", value: "1" }] },
                ],
                _meta: { antigravity: { eagerMcpServers: ["penpot"], systemPrompt: { append: "## Penforge rules" } } },
            },
        ]);
        assert.deepEqual(agent.messages("session/prompt")[0].prompt, [{ type: "text", text: "hi" }]);
        assert.deepEqual(agent.messages("session/set_model"), [], "agy keeps its own default model");
        assert.ok(agent.killed, "the process ends with the turn");
    });

    test("sends images and documents as content blocks", async () => {
        const processes = new FakeAgyProcesses();
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        await turn(
            runner,
            { id: "c1" },
            {
                text: "look",
                images: [{ mime: "image/png", base64: "iVBOR" }],
                documents: [{ mime: "application/pdf", base64: "JVBER", title: "brief v2.pdf" }],
            }
        );
        assert.deepEqual(processes.agent.messages("session/prompt")[0].prompt, [
            { type: "text", text: "look" },
            { type: "image", mimeType: "image/png", data: "iVBOR" },
            {
                type: "resource",
                resource: { uri: "attachment:///brief%20v2.pdf", mimeType: "application/pdf", blob: "JVBER" },
            },
        ]);
    });

    test("puts the system prompt ahead of the text when the agent takes none", async () => {
        const processes = new FakeAgyProcesses();
        processes.agent.capabilities = { loadSession: false };
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        await turn(runner);
        const agent = processes.agent;
        assert.equal(agent.messages("session/new")[0]._meta.antigravity.systemPrompt, undefined);
        const [instructions, text] = agent.messages("session/prompt")[0].prompt;
        assert.match(instructions.text, /^Instructions for this session[\s\S]*## Penforge rules$/);
        assert.deepEqual(text, { type: "text", text: "hi" });
    });

    test("passes the folders outside the project as workspace folders", async () => {
        const processes = new FakeAgyProcesses();
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        await turn(runner, { id: "c1" }, { text: "hi" }, options({ additionalDirectories: ["/apps/a", "/apps/b"] }));
        assert.deepEqual(processes.started[0].args, ["acp", "--add-dir", "/apps/a", "--add-dir", "/apps/b"]);
    });

    test("ends with an error when agy is missing", async () => {
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new MissingAgy(), new FakeAgyProcesses());
        assert.deepEqual(await turn(runner), [
            { kind: "error", message: 'The Antigravity command "agy" was not found on this computer.' },
        ]);
    });

    test("ends with an error when the process stops without a result", async () => {
        const processes = new FakeAgyProcesses();
        processes.agent.prompt = {
            play: async (agent: FakeAcpAgent) => {
                agent.die();
                return new Promise<AcpObject>(() => {});
            },
        };
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner);
        assert.deepEqual(events.at(-1), { kind: "error", message: "agy stopped: the agent stopped" });
    });
});

describe("the sessions and models of agy turns", () => {
    test("resume a session of agy and start a new one for any other", async () => {
        const processes = new FakeAgyProcesses();
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const resumed = await turn(runner, { id: "c1", resumeSessionId: "agy:old-1" });
        assert.deepEqual(resumed[0], { kind: "session", sessionId: "agy:old-1" });
        assert.equal(processes.agent.messages("session/resume")[0].sessionId, "old-1");
        assert.equal(processes.agent.messages("session/resume")[0].cwd, "/projects/p1");
        assert.deepEqual(processes.agent.messages("session/new"), []);

        processes.agent = new FakeAcpAgent();
        const claudeSession = await turn(runner, { id: "c1", resumeSessionId: "0b0c-claude" });
        assert.deepEqual(claudeSession[0], { kind: "session", sessionId: "agy:s1" });
        assert.deepEqual(processes.agent.messages("session/resume"), []);
    });

    test("start a new session when agy cannot resume the old one", async () => {
        const processes = new FakeAgyProcesses();
        processes.agent.failing.set("session/resume", "Resource not found");
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner, { id: "c1", resumeSessionId: "agy:gone" });
        assert.deepEqual(events[0], { kind: "session", sessionId: "agy:s1" });
        assert.equal(events.at(-1)!.kind, "done");
    });

    test("load the session without showing its history again where agy cannot resume", async () => {
        const processes = new FakeAgyProcesses();
        processes.agent.capabilities = { loadSession: true };
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner, { id: "c1", resumeSessionId: "agy:old-1" });
        assert.equal(processes.agent.messages("session/load")[0].sessionId, "old-1");
        assert.equal((events.at(-1) as { text: string }).text, "Hello");
    });

    test("choose the level of the user's model for a workflow alias", async () => {
        const processes = new FakeAgyProcesses();
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy("gemini-4-carbon-high"), processes);
        await turn(runner, { id: "c1" }, { text: "hi" }, options({ model: "sonnet" }));
        assert.deepEqual(processes.agent.messages("session/set_model"), [
            { sessionId: "s1", modelId: "gemini-4-carbon-medium" },
        ]);
    });

    test("fall back to the user's model when agy refuses the turn's model", async () => {
        const processes = new FakeAgyProcesses();
        processes.agent.failing.set("session/set_model", "unknown model");
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy("gemini-4-neon-low"), processes);
        const events = await turn(runner, { id: "c1" }, { text: "hi" }, options({ model: "claude-sonnet-4-5" }));
        assert.deepEqual(
            processes.agent.messages("session/set_model").map((params) => params.modelId),
            ["claude-sonnet-4-5", "gemini-4-neon-low"]
        );
        assert.equal(events.at(-1)!.kind, "done", "a refused model does not stop the turn");
    });
});

/** Prompt that uses a tool after asking permission for it, then answers with the outcome. */
class PermissionPrompt implements FakePrompt {
    public outcome: AcpObject | undefined;

    constructor(private readonly toolCall: AcpObject) {}

    public async play(agent: FakeAcpAgent, sessionId: string): Promise<AcpObject> {
        agent.update(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "First" },
            messageId: "step-1",
        });
        agent.update(sessionId, { sessionUpdate: "tool_call", status: "pending", ...this.toolCall });
        const answer = await agent.request("session/request_permission", {
            sessionId,
            toolCall: { sessionUpdate: "tool_call", status: "pending", ...this.toolCall },
            options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
            ],
        });
        this.outcome = answer.outcome;
        const allowed = answer.outcome?.optionId === "allow";
        agent.update(sessionId, {
            sessionUpdate: "tool_call_update",
            toolCallId: this.toolCall.toolCallId,
            status: allowed ? "completed" : "failed",
            content: allowed ? [] : [{ type: "content", content: { type: "text", text: "refused" } }],
        });
        agent.update(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Then" },
            messageId: "step-3",
        });
        return { stopReason: "end_turn" };
    }
}

describe("the tool uses of agy turns", () => {
    const deletePage = {
        toolCallId: "call-1",
        name: "mcp_penpot_execute_code",
        kind: "other",
        title: "Run mcp_penpot_execute_code",
        rawInput: { code: "page.remove()", toolSummary: "Remove the page" },
    };

    test("ask the turn's permission handler with Claude Code's tool names", async () => {
        const processes = new FakeAgyProcesses();
        const prompt = new PermissionPrompt(deletePage);
        processes.agent.prompt = prompt;
        const permissions = new RecordingPermissions({ allow: true });
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner, { id: "c1" }, { text: "hi" }, options({ permissions }));
        assert.deepEqual(
            permissions.requests.map(({ toolName, input }) => ({ toolName, input })),
            [{ toolName: "mcp__penpot__execute_code", input: { code: "page.remove()" } }]
        );
        assert.deepEqual(prompt.outcome, { outcome: "selected", optionId: "allow" });
        const tools = events.filter((event) => event.kind === "tool");
        assert.deepEqual(tools, [
            {
                kind: "tool",
                toolUseId: "call-1",
                toolName: "mcp__penpot__execute_code",
                status: "running",
                input: { code: "page.remove()" },
            },
            { kind: "tool", toolUseId: "call-1", toolName: "mcp__penpot__execute_code", status: "done" },
        ]);
        assert.equal((events.at(-1) as { text: string }).text, "First\n\nThen");
    });

    test("refuse what the handler refuses", async () => {
        const processes = new FakeAgyProcesses();
        const prompt = new PermissionPrompt({
            toolCallId: "call-2",
            name: "run_command",
            kind: "execute",
            rawInput: { CommandLine: "git push", WaitMsBeforeAsync: 5000 },
        });
        processes.agent.prompt = prompt;
        const permissions = new RecordingPermissions({ allow: false, message: "Not while the user is away" });
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events = await turn(runner, { id: "c1" }, { text: "hi" }, options({ permissions }));
        assert.deepEqual(permissions.requests[0].input, { command: "git push" });
        assert.equal(permissions.requests[0].toolName, "Bash");
        assert.deepEqual(prompt.outcome, { outcome: "selected", optionId: "deny" });
        assert.deepEqual(
            events.find((event) => event.kind === "tool" && event.status === "error"),
            { kind: "tool", toolUseId: "call-2", toolName: "Bash", status: "error", detail: "refused" }
        );
    });

    test("refuse requests Penforge does not know", async () => {
        const processes = new FakeAgyProcesses();
        let answer: AcpObject | undefined;
        processes.agent.prompt = {
            play: async (agent: FakeAcpAgent) => {
                answer = await agent.request("session/elicitation", { message: "Pick" });
                return { stopReason: "end_turn" };
            },
        };
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        await turn(runner);
        assert.equal(answer?.error?.code, -32601);
    });
});

describe("cancelling an agy turn", () => {
    test("asks agy to stop and ends the turn as cancelled", async () => {
        const processes = new FakeAgyProcesses();
        const abort = new AbortController();
        processes.agent.prompt = {
            play: async (agent: FakeAcpAgent, sessionId: string) => {
                const cancelled = agent.waitForCancel();
                agent.update(sessionId, {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "Once" },
                });
                await cancelled;
                return { stopReason: "cancelled" };
            },
        };
        const runner = new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes);
        const events: RunnerEvent[] = [];
        for await (const event of runner.send({ id: "c1" }, { text: "hi" }, options({ signal: abort.signal }))) {
            events.push(event);
            if (event.kind === "text") {
                runner.cancel("c1");
            }
        }
        assert.deepEqual(events.at(-1), { kind: "error", message: "cancelled" });
        assert.deepEqual(processes.agent.messages("session/cancel"), [{ sessionId: "s1" }]);
        assert.ok(processes.agent.killed);
    });
});

describe("the engine the user chose", () => {
    test("runs the turn on its runner and never hands it the other engine's session", async () => {
        const setting = { current: { engine: "claude" as "claude" | "agy" } };
        const claude = new FakeRunner();
        const processes = new FakeAgyProcesses();
        const engine = new EngineRunner(
            claude,
            new AgyAcpRunner({ mcpUrl: MCP_URL }, new FixedAgy(), processes),
            setting
        );
        assert.equal(engine.kind, "fake");

        await turn(engine, { id: "c1", resumeSessionId: "agy:s9" });
        assert.deepEqual(claude.received[0].conversation, { id: "c1" });
        await turn(engine, { id: "c1", resumeSessionId: "claude-1" });
        assert.deepEqual(claude.received[1].conversation, { id: "c1", resumeSessionId: "claude-1" });

        setting.current.engine = "agy";
        assert.equal(engine.kind, "agy-acp");
        const events = await turn(engine, { id: "c1", resumeSessionId: "claude-1" });
        assert.deepEqual(events[0], { kind: "session", sessionId: "agy:s1" });
        assert.equal(claude.received.length, 2);
    });
});
