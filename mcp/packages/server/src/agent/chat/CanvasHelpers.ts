import { appendFile, readFile, stat, writeFile } from "fs/promises";
import type { RunnerEvent } from "@penpot/mcp-common";
import { createLogger } from "../../logger";
import type { ProjectWorkspace } from "../workspace/ProjectWorkspace";
import { ConversationStore } from "./ConversationStore";

/**
 * Scripts with which Claude filled the `storage` object of `execute_code` in a conversation
 * (`.penforge/chat/<conversationId>.helpers.js`).
 *
 * `storage` lives in the user's tab: a reload, or closing Penforge, empties it. Claude keeps its
 * drawing helpers there, and once the scripts are also gone from its context it can only guess them
 * from the canvas, so new screens no longer match the earlier ones. The scripts are therefore kept as
 * they ran, oldest first, and {@link note} tells Claude where they are.
 */
export class CanvasHelpers {
    /** size above which the oldest scripts are dropped */
    public static readonly MAX_CHARS = 400_000;

    private static readonly TOOL = /(?:^|__)execute_code$/;
    /** names a script gives to `storage` or a part of it: `const L = storage.L`, `const { L, C: c } = storage` */
    private static readonly ALIAS = /([\w$]+)\s*=\s*storage\b(?!\s*\()|\{((?:[^{}]|\{[^{}]*\})*)\}\s*=\s*storage\b/g;

    private static readonly SEPARATOR = "\n// ===== script of ";

    private readonly logger = createLogger("CanvasHelpers");
    private readonly running = new Map<string, string>();
    private readonly file: string;

    /**
     * @param workspace - the project workspace
     * @param conversationId - the conversation
     */
    constructor(workspace: ProjectWorkspace, conversationId: string) {
        if (!ConversationStore.ID_PATTERN.test(conversationId)) {
            throw new Error(`Invalid conversation id ${JSON.stringify(conversationId)}`);
        }
        this.file = workspace.metaPath(`chat/${conversationId}.helpers.js`);
    }

    /**
     * Keeps the script of a finished `execute_code` call that filled `storage`. A script that failed
     * is kept too, marked: what it stored before the error was there. Never fails the turn.
     *
     * @param event - an event of the turn
     */
    public async observe(event: RunnerEvent): Promise<void> {
        if (event.kind !== "tool" || !CanvasHelpers.TOOL.test(event.toolName)) {
            return;
        }
        if (event.status === "running") {
            const code = (event.input as { code?: unknown } | undefined)?.code;
            if (typeof code === "string" && CanvasHelpers.fillsStorage(code)) {
                this.running.set(event.toolUseId, code);
            }
            return;
        }
        const code = this.running.get(event.toolUseId);
        this.running.delete(event.toolUseId);
        if (code === undefined) {
            return;
        }
        try {
            await this.append(code, event.status === "error");
        } catch (error) {
            this.logger.warn("Could not keep a canvas helper script: %s", String(error));
        }
    }

    /**
     * System prompt section that tells Claude about the kept scripts.
     *
     * @returns the section, or undefined when the conversation has none
     */
    public async note(): Promise<string | undefined> {
        const size = await stat(this.file).then(
            (info) => info.size,
            () => 0
        );
        if (size === 0) {
            return undefined;
        }
        return [
            "## Your canvas helpers",
            "`storage` of `execute_code` lives in the user's tab and is empty after the tab or Penforge was " +
                "closed. The scripts with which you filled it in this conversation are kept, oldest first, in " +
                `\`${this.file}\`. When a helper you made earlier is missing from \`storage\`, read that file and ` +
                "define the helper again from it, so that new work matches the earlier screens; do not guess it " +
                "from the canvas. A later script replaces what an earlier one stored under the same name. Run the " +
                "definitions only: the lines that draw have already drawn.",
        ].join("\n");
    }

    /**
     * Tells whether a script puts something into `storage`.
     *
     * @param code - the script
     */
    public static fillsStorage(code: string): boolean {
        const names = new Set(["storage"]);
        for (const [, name, destructured] of code.matchAll(CanvasHelpers.ALIAS)) {
            for (const part of name ? [name] : destructured.split(",")) {
                const alias = part.split("=")[0].split(":").at(-1)!.trim();
                if (/^[\w$]+$/.test(alias)) {
                    names.add(alias);
                }
            }
        }
        const target = `(?<![\\w$.])(?:${[...names].map((name) => name.replace(/\$/g, "\\$&")).join("|")})`;
        return new RegExp(
            `${target}(?:\\??\\.[\\w$]+|\\[[^\\]]+\\])+\\s*(?:\\?\\?|\\|\\|)?=(?![=>])|Object\\.assign\\(\\s*${target}(?![\\w$])`
        ).test(code);
    }

    private async append(code: string, failed: boolean): Promise<void> {
        const mark = failed ? " (ended with an error)" : "";
        await appendFile(
            this.file,
            `${CanvasHelpers.SEPARATOR}${new Date().toISOString()}${mark}\n${code.trim()}\n`,
            "utf8"
        );
        if ((await stat(this.file)).size > CanvasHelpers.MAX_CHARS) {
            await this.dropOldest();
        }
    }

    private async dropOldest(): Promise<void> {
        const scripts = (await readFile(this.file, "utf8")).split(CanvasHelpers.SEPARATOR).filter(Boolean);
        // room for some more scripts before the next cut
        const target = CanvasHelpers.MAX_CHARS * 0.8;
        let total = scripts.reduce((sum, script) => sum + script.length, 0);
        while (scripts.length > 1 && total > target) {
            total -= scripts.shift()!.length;
        }
        await writeFile(this.file, scripts.map((script) => `${CanvasHelpers.SEPARATOR}${script}`).join(""), "utf8");
    }
}
