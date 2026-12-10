import type {
    SettingsAgyCheckedMessage,
    SettingsAgyCheckMessage,
    SettingsGetMessage,
    SettingsMessage,
    SettingsSetMessage,
    SettingsTestedMessage,
    SettingsTestMessage,
} from "@penpot/mcp-common";
import { createLogger } from "../../logger";
import { AgentError } from "../AgentClient";
import { AgyModels } from "../agy/AgyModels";
import type { AgySource } from "../agy/AgySource";
import { ClaudeCommandName } from "../claude/ClaudeCommandName";
import type { ClaudeSource } from "../claude/ClaudeSource";
import { PermissionModeState } from "../permissions/PermissionModeState";
import { UserSettings, type UserSettingsValues } from "./UserSettings";

/** Connection that reads or changes settings. */
export interface SettingsClient {
    /** whether the client runs on the same computer as the daemon */
    readonly isLocal: boolean;
    /** permission mode of the connection, from {@link SettingsService.modeForConnection} */
    readonly permissionMode: PermissionModeState;
    send(message: SettingsMessage | SettingsTestedMessage | SettingsAgyCheckedMessage): void;
}

/** What the local daemon keeps for its user. */
export interface LocalSettings {
    settings: UserSettings;
    claude: ClaudeSource;
    /** finds and tries the Antigravity CLI */
    agy: AgySource;
}

/**
 * Handler of the settings messages: `settings.get`, `settings.set`, `settings.test`,
 * `settings.agy.check`.
 *
 * The local daemon stores the settings on this computer; they hold for all its connections. In
 * server mode a connection only has a permission mode of its own, which starts as `manual`, and the
 * engine settings (engine, Claude and `agy` commands, `agy` model) can be neither read nor set.
 */
export class SettingsService {
    private readonly logger = createLogger("SettingsService");
    private readonly machineMode: PermissionModeState | null;
    private readonly clients = new Set<SettingsClient>();

    /**
     * @param local - the settings of this computer, or null in server mode
     */
    constructor(private readonly local: LocalSettings | null) {
        this.machineMode = local ? new PermissionModeState(local.settings.current.permissionMode) : null;
    }

    /** Gets the permission mode of a new connection. */
    public modeForConnection(): PermissionModeState {
        return this.machineMode ?? new PermissionModeState();
    }

    /**
     * Adds an authenticated client, which is told about changes other clients make.
     *
     * @returns removes it
     */
    public connect(client: SettingsClient): () => void {
        this.clients.add(client);
        return () => this.clients.delete(client);
    }

    /** Handles `settings.get`. */
    public get(client: SettingsClient, message: SettingsGetMessage): void {
        client.send(this.state(client, message.rid));
    }

    /** Handles `settings.set`. */
    public async set(client: SettingsClient, message: SettingsSetMessage): Promise<void> {
        // checked first: a refused value changes nothing else either
        const engineChanges = this.acceptEngineSettings(client, message);
        const { permissionMode } = message;
        if (this.local) {
            await this.local.settings.update({
                ...engineChanges,
                ...(permissionMode === undefined ? {} : { permissionMode }),
            });
        }
        if (permissionMode !== undefined) {
            this.logger.info("Permission mode: %s", permissionMode);
            client.permissionMode.set(permissionMode);
        }
        for (const [name, value] of Object.entries(engineChanges)) {
            this.logger.info("Setting %s: %s", name, value);
        }
        client.send(this.state(client, message.rid));
        if (this.local) {
            for (const other of this.clients) {
                if (other !== client) {
                    other.send(this.state(other));
                }
            }
        }
    }

    /** Handles `settings.test`. */
    public async test(client: SettingsClient, message: SettingsTestMessage): Promise<void> {
        const claudeCommand = this.acceptCommand(client, message.claudeCommand);
        const { found, command, version, problem } = await this.local!.claude.check(claudeCommand);
        client.send({
            type: "settings.tested",
            rid: message.rid,
            claudeCommand,
            found,
            ...(command ? { kind: command.kind } : {}),
            ...(command?.path !== undefined ? { path: command.path } : {}),
            ...(version !== undefined ? { version } : {}),
            ...(problem !== undefined ? { problem } : {}),
        });
    }

    /** Handles `settings.agy.check`. */
    public async checkAgy(client: SettingsClient, message: SettingsAgyCheckMessage): Promise<void> {
        const agyCommand = this.acceptAgyCommand(client, message.agyCommand);
        const { found, path, version, models, problem } = await this.local!.agy.check(agyCommand);
        client.send({
            type: "settings.agy.checked",
            rid: message.rid,
            agyCommand,
            found,
            ...(path !== undefined ? { path } : {}),
            ...(version !== undefined ? { version } : {}),
            ...(models !== undefined ? { models } : {}),
            ...(problem !== undefined ? { problem } : {}),
        });
    }

    private state(client: SettingsClient, rid?: string): SettingsMessage {
        const engine = this.local && client.isLocal ? this.local.settings.current : null;
        return {
            type: "settings",
            ...(rid !== undefined ? { rid } : {}),
            scope: this.local ? "machine" : "session",
            permissionMode: client.permissionMode.mode,
            ...(engine
                ? {
                      claudeCommand: engine.claudeCommand,
                      engine: engine.engine,
                      agyCommand: engine.agyCommand,
                      agyModel: engine.agyModel,
                  }
                : {}),
        };
    }

    /** Checks the engine settings of a `settings.set`; any of them needs a client of this computer. */
    private acceptEngineSettings(
        client: SettingsClient,
        message: SettingsSetMessage
    ): Partial<Omit<UserSettingsValues, "permissionMode">> {
        const { claudeCommand, engine, agyCommand, agyModel } = message;
        const changes: Partial<Omit<UserSettingsValues, "permissionMode">> = {};
        if (claudeCommand !== undefined) {
            changes.claudeCommand = this.acceptCommand(client, claudeCommand);
        }
        if (agyCommand !== undefined) {
            changes.agyCommand = this.acceptAgyCommand(client, agyCommand);
        }
        if (agyModel !== undefined) {
            this.requireLocal(client, "The Antigravity model");
            const model = AgyModels.parse(agyModel);
            if (model === null) {
                throw new AgentError("bad-request", "Use a model id that `agy models` lists", "agy-model");
            }
            changes.agyModel = model;
        }
        if (engine !== undefined) {
            this.requireLocal(client, "The AI engine");
            changes.engine = engine;
        }
        return changes;
    }

    private acceptCommand(client: SettingsClient, value: string): string {
        this.requireLocal(client, "The Claude command");
        const command = ClaudeCommandName.parse(value);
        if (command === null) {
            throw new AgentError(
                "bad-request",
                "Use the name of a command or an absolute path, without arguments",
                "claude-command"
            );
        }
        return command;
    }

    private acceptAgyCommand(client: SettingsClient, value: string): string {
        this.requireLocal(client, "The Antigravity command");
        const command = ClaudeCommandName.parse(value, process.platform, UserSettings.DEFAULT_AGY_COMMAND);
        if (command === null) {
            throw new AgentError(
                "bad-request",
                "Use the name of a command or an absolute path, without arguments",
                "agy-command"
            );
        }
        return command;
    }

    /**
     * Refuses a client that may not change a setting of this computer.
     *
     * @param setting - the setting, for the error text
     */
    private requireLocal(client: SettingsClient, setting: string): void {
        if (!this.local || !client.isLocal) {
            throw new AgentError("forbidden", `${setting} belongs to the computer the daemon runs on`);
        }
    }
}
