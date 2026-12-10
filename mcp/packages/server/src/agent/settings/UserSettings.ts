import { randomBytes } from "crypto";
import { readFileSync } from "fs";
import { mkdir, rm, writeFile } from "fs/promises";
import { dirname } from "path";
import type { AiEngine, PermissionMode } from "@penpot/mcp-common";
import { createLogger } from "../../logger";
import { AgyModels } from "../agy/AgyModels";
import { ClaudeCommandName } from "../claude/ClaudeCommandName";
import { renameWithRetry } from "../workspace/renameWithRetry";

/** Settings the user edits in the app. */
export interface UserSettingsValues {
    claudeCommand: string;
    permissionMode: PermissionMode;
    /** program that runs the turns */
    engine: AiEngine;
    /** command that starts the Antigravity CLI */
    agyCommand: string;
    /** model of the Antigravity CLI, "" for its own default */
    agyModel: string;
}

/**
 * Settings of this computer the user edits in the app (`<PENFORGE_HOME>/settings.json`).
 *
 * A missing or damaged file, or a value that is not acceptable, counts as the default.
 */
export class UserSettings {
    /** Command that starts the Antigravity CLI until the user sets another one. */
    public static readonly DEFAULT_AGY_COMMAND = "agy";

    private readonly logger = createLogger("UserSettings");
    private values: UserSettingsValues;
    /** writes one after the other, so that the last change ends up in the file */
    private writing: Promise<void> = Promise.resolve();

    /**
     * @param path - the settings file
     */
    constructor(private readonly path: string) {
        this.values = this.read();
    }

    /** The settings in force. */
    public get current(): Readonly<UserSettingsValues> {
        return this.values;
    }

    /**
     * Changes settings; they are in force at once and stored.
     *
     * @param changes - the settings to change
     */
    public async update(changes: Partial<UserSettingsValues>): Promise<void> {
        this.values = { ...this.values, ...changes };
        const write = this.writing.then(() => this.write());
        this.writing = write.catch(() => {});
        await write;
    }

    private read(): UserSettingsValues {
        let stored: Partial<Record<keyof UserSettingsValues, unknown>> = {};
        try {
            stored = (JSON.parse(readFileSync(this.path, "utf8")) ?? {}) as typeof stored;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                this.logger.warn("Settings file %s cannot be read; the defaults hold", this.path);
            }
        }
        const text = (value: unknown) => (typeof value === "string" ? value : "");
        const agyCommand = ClaudeCommandName.parse(
            text(stored.agyCommand),
            process.platform,
            UserSettings.DEFAULT_AGY_COMMAND
        );
        return {
            claudeCommand: ClaudeCommandName.parse(text(stored.claudeCommand)) ?? ClaudeCommandName.DEFAULT,
            permissionMode: stored.permissionMode === "auto" ? "auto" : "manual",
            engine: stored.engine === "agy" ? "agy" : "claude",
            agyCommand: agyCommand ?? UserSettings.DEFAULT_AGY_COMMAND,
            agyModel: AgyModels.parse(text(stored.agyModel)) ?? "",
        };
    }

    private async write(): Promise<void> {
        await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
        const temporary = `${this.path}.${randomBytes(6).toString("hex")}.tmp`;
        try {
            await writeFile(temporary, `${JSON.stringify(this.values, null, 4)}\n`, { mode: 0o600 });
            await renameWithRetry(temporary, this.path);
        } finally {
            await rm(temporary, { force: true });
        }
    }
}
