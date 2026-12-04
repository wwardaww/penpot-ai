import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkflowToolsApi } from "@penpot/mcp-common";
import { ClientMessageSchema } from "../ClientMessageSchema";
import { AttachmentPrompt } from "./AttachmentPrompt";

const ADMIN_ID = "22222222-2222-4222-8222-222222222222";

/** Tab tools answering `read_project_file` with `overview` and recording the calls. */
function fakeTools(overview: string, calls: unknown[][] = [], isError = false): WorkflowToolsApi {
    return {
        async list() {
            return ["get_node_properties", "read_project_file"];
        },
        async call(name: string, args: Record<string, unknown>) {
            calls.push([name, args]);
            return { isError, text: overview };
        },
    } as unknown as WorkflowToolsApi;
}

test("an attached Penpot file comes with its overview and the read-only rule", async () => {
    const calls: unknown[][] = [];
    const overview = JSON.stringify({ id: ADMIN_ID, name: "Admin", pages: [{ id: "p1", name: "Users" }] });
    const input = await new AttachmentPrompt(fakeTools(overview, calls)).build("bak: admin tasarımı bu", [
        { kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" },
    ]);

    assert.deepEqual(calls, [["read_project_file", { fileId: ADMIN_ID }]]);
    assert.match(input.text, /^bak: admin tasarımı bu\n\nAttached by the user:\n/);
    assert.match(input.text, /Penpot file "Admin" \(fileId 22222222-[^)]*\), another file of this project/);
    assert.match(input.text, /It is read-only: read it with `read_project_file`/);
    assert.match(input.text, /never try to change or open it/);
    assert.ok(input.text.includes(`<penpot-file name="Admin" fileId="${ADMIN_ID}">\n${overview}\n</penpot-file>`));
});

test("a long overview is cut and a failed one leaves only the line", async () => {
    const long = "x".repeat(AttachmentPrompt.MAX_OVERVIEW_CHARS + 50);
    const cut = await new AttachmentPrompt(fakeTools(long)).build("look", [
        { kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" },
    ]);
    assert.match(cut.text, /…\(truncated; read the pages you need with read_project_file\)/);
    assert.ok(cut.text.length < AttachmentPrompt.MAX_OVERVIEW_CHARS + 1000);

    const failed = await new AttachmentPrompt(fakeTools("no plugin", [], true)).build("look", [
        { kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" },
    ]);
    assert.match(failed.text, /Penpot file "Admin"/);
    assert.doesNotMatch(failed.text, /<penpot-file/);
});

test("without tab tools the file is still named with how to read it", async () => {
    const input = await new AttachmentPrompt(null).build("look", [
        { kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" },
    ]);
    assert.match(input.text, /Penpot file "Admin" .*read it with `read_project_file`/);
});

test("chat.send accepts a Penpot file attachment", () => {
    const parsed = ClientMessageSchema.parse({
        type: "chat.send",
        rid: "r1",
        conversationId: "c1",
        messageId: "m1",
        text: "bak",
        attachments: [{ kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" }],
    });
    assert.ok("message" in parsed, JSON.stringify(parsed));
    assert.deepEqual((parsed.message as any).attachments, [{ kind: "penpot-file", fileId: ADMIN_ID, name: "Admin" }]);
});
