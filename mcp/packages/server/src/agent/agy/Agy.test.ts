import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AcpTurnMapper } from "./AcpTurnMapper";
import { AgyModels } from "./AgyModels";
import { AgyToolCall } from "./AgyToolCall";

describe("the models of agy", () => {
    test("accept an id of `agy models` or nothing, and nothing else", () => {
        assert.equal(AgyModels.parse(" gemini-4-neon-low "), "gemini-4-neon-low");
        assert.equal(AgyModels.parse(""), "");
        for (const value of ["gemini 4", "--model=x", "a;b", "-x", "x".repeat(101)]) {
            assert.equal(AgyModels.parse(value), null, value);
        }
    });

    test("count as Claude only for Anthropic's models", () => {
        assert.ok(AgyModels.isClaude("claude-opus-5-5-high"));
        assert.ok(!AgyModels.isClaude("gemini-4-neon-high"));
        assert.ok(!AgyModels.isClaude(""), "the default of agy is a Gemini model");
    });

    test("map the workflow aliases to a level of the user's family", () => {
        assert.deepEqual(AgyModels.candidates("gemini-4-carbon-high", "haiku"), [
            "gemini-4-carbon-low",
            "gemini-4-carbon-high",
        ]);
        assert.deepEqual(AgyModels.candidates("", "opus"), ["gemini-4-neon-high"]);
        assert.deepEqual(AgyModels.candidates("claude-sonnet-5-5-low", "sonnet"), [
            "claude-sonnet-5-5-medium",
            "claude-sonnet-5-5-low",
        ]);
        assert.deepEqual(AgyModels.candidates("gemini-pro-orchestrator", "opus"), ["gemini-pro-orchestrator"]);
    });

    test("try a model id the turn names before the user's", () => {
        assert.deepEqual(AgyModels.candidates("gemini-4-neon-low", "gemini-4-hydrogen-low"), [
            "gemini-4-hydrogen-low",
            "gemini-4-neon-low",
        ]);
        assert.deepEqual(AgyModels.candidates("gemini-4-neon-low"), ["gemini-4-neon-low"]);
        assert.deepEqual(AgyModels.candidates(""), [], "agy keeps its default");
    });

    test("are read from the output of `agy models`", () => {
        const output =
            "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n\n";
        assert.deepEqual(AgyModels.parseList(output), [
            { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
            { id: "claude-opus-5-5-low", label: "Claude Opus 5.5 (Low)" },
        ]);
    });
});

describe("the tool calls of agy in Claude Code's terms", () => {
    const translate = (toolCall: Record<string, unknown>) => {
        const call = AgyToolCall.from({ toolCallId: "t", ...toolCall });
        return { toolName: call.toolName, input: call.input };
    };

    test("name the Penpot tools as Claude does", () => {
        assert.deepEqual(
            translate({ name: "mcp_penpot_list_boards", rawInput: { toolSummary: "List", sessionId: "m1" } }),
            {
                toolName: "mcp__penpot__list_boards",
                input: { sessionId: "m1" },
            }
        );
        assert.deepEqual(
            translate({
                name: "call_mcp_tool",
                rawInput: { ServerName: "penpot", ToolName: "execute_code", Arguments: '{"code":"1"}' },
            }),
            { toolName: "mcp__penpot__execute_code", input: { code: "1" } }
        );
    });

    test("give file and shell tools the input the permission policy reads", () => {
        assert.deepEqual(
            translate({ name: "write_file", rawInput: { Path: "/p/a.txt", Content: "hi", Overwrite: true } }),
            {
                toolName: "Write",
                input: { file_path: "/p/a.txt", content: "hi" },
            }
        );
        assert.deepEqual(translate({ name: "edit_file", rawInput: { Path: "/p/b.ts", Edits: [] } }), {
            toolName: "Edit",
            input: { file_path: "/p/b.ts" },
        });
        assert.deepEqual(translate({ name: "read_file", rawInput: { Path: "/etc/hosts" } }), {
            toolName: "Read",
            input: { file_path: "/etc/hosts" },
        });
        assert.deepEqual(
            translate({ name: "run_command", rawInput: { CommandLine: "npm test", toolSummary: "Test" } }),
            {
                toolName: "Bash",
                input: { command: "npm test" },
            }
        );
        assert.deepEqual(translate({ name: "search_web", rawInput: { query: "penpot" } }), {
            toolName: "WebSearch",
            input: { query: "penpot" },
        });
    });

    test("fall back to the ACP kind and locations of an unknown tool", () => {
        assert.deepEqual(translate({ name: "remove_file", kind: "delete", locations: [{ path: "/p/old.txt" }] }), {
            toolName: "Write",
            input: { file_path: "/p/old.txt" },
        });
        assert.deepEqual(translate({ name: "invoke_subagent", kind: "other", rawInput: { Prompt: "x" } }), {
            toolName: "invoke_subagent",
            input: { Prompt: "x" },
        });
    });
});

describe("the updates of an ACP turn", () => {
    test("join the agent's messages by a blank line and leave out thoughts", () => {
        const mapper = new AcpTurnMapper("m");
        const text = (value: string, messageId?: string) =>
            mapper.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value }, messageId });
        assert.deepEqual(text("A", "step-1"), [{ kind: "text", messageId: "m", text: "A" }]);
        assert.deepEqual(text("B", "step-1"), [{ kind: "text", messageId: "m", text: "B" }]);
        assert.deepEqual(
            mapper.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "x" } }),
            []
        );
        assert.deepEqual(text("C", "step-4"), [{ kind: "text", messageId: "m", text: "\n\nC" }]);
        assert.deepEqual(mapper.finish({ stopReason: "end_turn" }), {
            kind: "done",
            messageId: "m",
            text: "AB\n\nC",
            usage: { inputTokens: undefined, outputTokens: undefined },
        });
    });

    test("report each tool call once as running, then its outcome", () => {
        const mapper = new AcpTurnMapper("m");
        const call = { toolCallId: "t1", name: "run_command", kind: "execute", rawInput: { CommandLine: "ls" } };
        assert.equal(mapper.update({ sessionUpdate: "tool_call", status: "in_progress", ...call }).length, 1);
        assert.deepEqual(mapper.update({ sessionUpdate: "tool_call_update", status: "pending", ...call }), []);
        assert.deepEqual(
            mapper.update({
                sessionUpdate: "tool_call_update",
                toolCallId: "t1",
                status: "failed",
                rawOutput: { output: "No such file" },
            }),
            [{ kind: "tool", toolUseId: "t1", toolName: "Bash", status: "error", detail: "No such file" }]
        );
    });

    test("show a plan as a TodoWrite call", () => {
        const mapper = new AcpTurnMapper("m");
        const events = mapper.update({
            sessionUpdate: "plan",
            entries: [{ content: "Draw the header", status: "in_progress", priority: "high" }],
        });
        assert.deepEqual(events[0], {
            kind: "tool",
            toolUseId: "plan-1",
            toolName: "TodoWrite",
            status: "running",
            input: { todos: [{ content: "Draw the header", status: "in_progress" }] },
        });
        assert.equal(events[1].kind === "tool" && events[1].status, "done");
    });

    test("end a cancelled or refused turn with an error", () => {
        assert.deepEqual(new AcpTurnMapper("m").finish({ stopReason: "cancelled" }), {
            kind: "error",
            message: "cancelled",
        });
        assert.equal(new AcpTurnMapper("m").finish({ stopReason: "refusal" }).kind, "error");
    });
});
