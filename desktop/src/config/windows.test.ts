import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appWindowPreferences } from "./windows";

describe("windows that show Penpot", () => {
    it("keep their speed while minimized or covered", () => {
        assert.equal(appWindowPreferences().backgroundThrottling, false);
    });

    it("stay isolated from Node, with or without a preload", () => {
        const isolated = { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false };
        assert.deepEqual(appWindowPreferences(), isolated);
        assert.deepEqual(appWindowPreferences("/app/appPreload.js"), { preload: "/app/appPreload.js", ...isolated });
    });
});
