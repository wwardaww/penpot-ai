import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { AgentContext, RunnerEvent } from "@penpot/mcp-common";
import type { AgentClient } from "../AgentClient";
import { PromptRegistry } from "../prompts/promptRegistry";
import { FakeRunner, type FakeRunnerScript } from "../runner/FakeRunner";
import { ProjectWorkspace } from "../workspace/ProjectWorkspace";
import { CanvasHelpers } from "./CanvasHelpers";
import { ChatService } from "./ChatService";
import { TurnRunner } from "./TurnRunner";

const TOOL = "mcp__penpot__execute_code";
let projectsDir: string;
let workspace: ProjectWorkspace;

beforeEach(() => {
    projectsDir = mkdtempSync(join(tmpdir(), "penforge-helpers-"));
    workspace = new ProjectWorkspace(projectsDir, "project-1");
    mkdirSync(join(workspace.metaDir, "chat"), { recursive: true });
});

afterEach(() => {
    rmSync(projectsDir, { recursive: true, force: true });
});

function kept(conversationId = "conv"): string {
    return readFileSync(join(workspace.metaDir, "chat", `${conversationId}.helpers.js`), "utf8");
}

async function ran(helpers: CanvasHelpers, id: string, code: string, status: "done" | "error" = "done") {
    await helpers.observe({ kind: "tool", toolUseId: id, toolName: TOOL, status: "running", input: { code } });
    await helpers.observe({ kind: "tool", toolUseId: id, toolName: TOOL, status });
}

describe("canvas helpers of a conversation", () => {
    test("knows the scripts that fill storage", () => {
        for (const code of [
            "storage.L = { rope: 1 };",
            "storage.L.put = (a) => a;",
            "storage['x'] = 1;",
            "storage.cache ??= {};",
            "Object.assign(storage, { box });",
            "const { L } = storage;\nL.rope = (from, to) => from;",
            "const L = storage.L; L.panel = function (b) {};",
            "const L=storage.L;L.meter=(p,v=Math.max(1,2))=>p;",
            "const L=storage.L,{C}=L;const mark=1;L.mark=mark;",
            "const {C, L: lib = {}} = storage; lib.sizes = {};",
            "const $=storage;$.a=1;",
            "const L = storage.L; Object.assign(L, { a: 1 });",
        ]) {
            assert.equal(CanvasHelpers.fillsStorage(code), true, code);
        }
        for (const code of [
            "return penpot.currentPage.name;",
            "return { L: storage.L ? 1 : null };",
            "if (storage.L === undefined) { return null; }",
            "const { L } = storage; const b = L.panel(1); b.name = 'Panel'; b.x = 10;",
            "board.onClick = () => 1;",
            "const L = storage.L; Object.assign(board, { x: L.x });",
            "const L = storage.L; b.L.x = 1; if (L.x == 1) return;",
        ]) {
            assert.equal(CanvasHelpers.fillsStorage(code), false, code);
        }
    });

    test("keeps them in the order they ran and tells Claude where", async () => {
        const helpers = new CanvasHelpers(workspace, "conv");
        assert.equal(await helpers.note(), undefined);
        await ran(helpers, "1", "storage.L = { a: 1 };");
        await ran(helpers, "2", "return storage.L;");
        await ran(helpers, "3", "storage.L.b = 2; boom();", "error");
        const text = kept();
        assert.ok(text.indexOf("a: 1") < text.indexOf("storage.L.b = 2"));
        assert.match(text, /\(ended with an error\)\nstorage\.L\.b/);
        assert.doesNotMatch(text, /return storage\.L/);
        // a new instance, as after a restart
        const note = await new CanvasHelpers(workspace, "conv").note();
        assert.ok(note!.includes(join(workspace.metaDir, "chat", "conv.helpers.js")));
        assert.equal(await new CanvasHelpers(workspace, "other").note(), undefined);
    });

    test("drops the oldest scripts when the file grows too large", async () => {
        const helpers = new CanvasHelpers(workspace, "conv");
        const filler = "x".repeat(CanvasHelpers.MAX_CHARS / 4);
        for (let n = 1; n <= 5; n++) {
            await ran(helpers, String(n), `storage.s${n} = "${filler}";`);
        }
        const text = kept();
        assert.ok(text.length <= CanvasHelpers.MAX_CHARS);
        assert.doesNotMatch(text, /storage\.s1 =/);
        assert.match(text, /storage\.s5 =/);
    });

    test("a chat turn keeps its scripts, and the next turn is told about them", async () => {
        const script: FakeRunnerScript = {
            async *play(_conversation, _input, _opts, messageId): AsyncIterable<RunnerEvent> {
                const tool = { kind: "tool", toolUseId: "t1", toolName: TOOL } as const;
                yield { ...tool, status: "running", input: { code: "storage.box = () => 1;" } };
                yield { ...tool, status: "done" };
                yield { kind: "done", messageId, text: "ok" };
            },
        };
        const runner = new FakeRunner(script);
        const chat = new ChatService(new TurnRunner(runner, PromptRegistry.locate()), {
            save: async () => null,
            restore: async () => undefined,
        });
        const context = {
            fileId: "f",
            fileName: "File",
            projectId: "project-1",
            teamId: "t",
            pageId: "p1",
            persona: "designer",
            platform: "web",
        } as AgentContext;
        const client: AgentClient = {
            id: "c1",
            closed: new AbortController().signal,
            send: () => undefined,
            setup: async () => ({
                context,
                workspace,
                tools: null,
                permissions: { decide: async () => ({ allow: true }) },
            }),
        };
        const send = (rid: string) =>
            chat.send(client, { type: "chat.send", rid, conversationId: "conv", text: "draw" } as any);
        await send("r1");
        await send("r2");
        assert.match(kept(), /storage\.box = \(\) => 1;/);
        assert.doesNotMatch(runner.received[0].opts.systemPromptAppend ?? "", /Your canvas helpers/);
        assert.match(runner.received[1].opts.systemPromptAppend ?? "", /## Your canvas helpers/);
    });
});
