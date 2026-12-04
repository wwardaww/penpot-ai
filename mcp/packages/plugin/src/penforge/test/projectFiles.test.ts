import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PenforgeApi } from "../PenforgeApi.ts";
import { ProjectFileReader } from "../projectFiles.ts";

const OPEN_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TEAM_ID = "44444444-4444-4444-8444-444444444444";

/** Management API with one project holding the open file and an admin file. */
function fakeMgmt(reads: unknown[][] = []): any {
    const project = {
        id: PROJECT_ID,
        name: "çağatay sama",
        async listFiles() {
            return [
                { id: OPEN_ID, name: "App", modifiedAt: "2026-12-01T10:00:00.000Z" },
                { id: ADMIN_ID, name: "Admin dashboard", modifiedAt: "2026-12-02T10:00:00.000Z" },
            ];
        },
    };
    return {
        workspace: { status: "ready", fileId: OPEN_ID },
        async getFile(id: string) {
            return { id, teamId: TEAM_ID, projectId: PROJECT_ID };
        },
        async listProjects(options: { teamId: string }) {
            assert.equal(options.teamId, TEAM_ID);
            return [{ id: "other", name: "Other" }, project];
        },
        async penforgeReadFile(fileId: string, options: object) {
            reads.push([fileId, options]);
            return { id: fileId, name: "Admin dashboard", pages: [] };
        },
    };
}

afterEach(() => {
    delete (globalThis as any).penpotMgmt;
});

test("list returns the files of the open file's project and marks the open one", async () => {
    const listing = await new ProjectFileReader(fakeMgmt()).list();
    assert.deepEqual(listing, {
        projectId: PROJECT_ID,
        projectName: "çağatay sama",
        openFileId: OPEN_ID,
        files: [
            { id: OPEN_ID, name: "App", modifiedAt: "2026-12-01T10:00:00.000Z", open: true },
            { id: ADMIN_ID, name: "Admin dashboard", modifiedAt: "2026-12-02T10:00:00.000Z" },
        ],
    });
});

test("list fails without an open file", async () => {
    const mgmt = fakeMgmt();
    mgmt.workspace = { status: "none" };
    await assert.rejects(new ProjectFileReader(mgmt).list(), /No Penpot file is open/);
});

test("read passes the page, node and depth to the management API", async () => {
    const reads: unknown[][] = [];
    (globalThis as any).penpotMgmt = fakeMgmt(reads);
    const outline = await PenforgeApi.readProjectFile({ fileId: ADMIN_ID, pageId: "p1", depth: 2 });
    assert.deepEqual(outline, { id: ADMIN_ID, name: "Admin dashboard", pages: [] });
    assert.deepEqual(reads, [[ADMIN_ID, { pageId: "p1", depth: 2 }]]);
});

test("read explains an old frontend without the read call", async () => {
    const mgmt = fakeMgmt();
    delete mgmt.penforgeReadFile;
    await assert.rejects(new ProjectFileReader(mgmt).read({ fileId: ADMIN_ID }), /Rebuild the frontend/);
});

test("the API reports a plugin without the management API", () => {
    assert.throws(() => PenforgeApi.listProjectFiles(), /management API is not available/);
});
