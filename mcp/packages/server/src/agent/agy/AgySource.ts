import { tmpdir } from "os";
import type { AgyCommandProblem, AgyModelOption } from "@penpot/mcp-common";
import type { ClaudeCommands } from "../claude/ClaudeCommands";
import { CommandLauncher } from "../process/CommandLauncher";
import { ProcessTree } from "../process/ProcessTree";
import { AgyModels } from "./AgyModels";

/** The user's settings of the Antigravity CLI. */
export interface AgySettings {
    /** command that starts `agy` */
    agyCommand: string;
    /** model id, "" for the default of `agy` */
    agyModel: string;
}

/** The `agy` program and model of one turn. */
export interface AgyTurnCommand {
    /** file of the program */
    path: string;
    /** the user's model, "" for the default of `agy` */
    model: string;
    /** environment the program starts with */
    env: NodeJS.ProcessEnv;
}

/** Source of the `agy` program of a turn. */
export interface AgyTurnSource {
    /**
     * Gets the program of the next turn.
     *
     * @throws Error when this computer has no such program
     */
    forTurn(): Promise<AgyTurnCommand>;
}

/** Outcome of trying an `agy` command. */
export interface AgyCheck {
    found: boolean;
    path?: string;
    version?: string;
    models?: AgyModelOption[];
    problem?: AgyCommandProblem;
}

/**
 * Source of the Antigravity CLI the `agy` engine runs, so that a change of the settings holds from
 * the next turn on.
 *
 * The command is looked up like the Claude command (`PATH`, the usual install folders, the user's
 * shell), but it has to be a program: `agy acp` speaks over its standard streams, which an alias of
 * the shell does not keep.
 */
export class AgySource implements AgyTurnSource {
    private static readonly CHECK_TIMEOUT_MS = 30_000;
    private static readonly MAX_OUTPUT = 64 * 1024;
    private static readonly VERSION = /^\s*v?(\d+\.\d+\.\d+[A-Za-z0-9.+-]*)/;

    /**
     * @param commands - finds commands
     * @param current - gets the settings in force
     */
    constructor(
        private readonly commands: ClaudeCommands,
        private readonly current: () => AgySettings
    ) {}

    /** Whether the next turn runs one of Claude's models through `agy`. */
    public get isClaude(): boolean {
        return AgyModels.isClaude(this.current().agyModel);
    }

    public async forTurn(): Promise<AgyTurnCommand> {
        const { agyCommand, agyModel } = this.current();
        const path = await this.find(agyCommand);
        if (path === undefined) {
            throw new Error(
                `The Antigravity command "${agyCommand}" was not found on this computer. Change it in Settings > AI.`
            );
        }
        return { path, model: agyModel, env: this.commands.environment };
    }

    /**
     * Tries a command: finds it, asks for its version and for the models of the account.
     *
     * @param value - the command, as `ClaudeCommandName` accepts it
     */
    public async check(value: string): Promise<AgyCheck> {
        const path = await this.find(value);
        if (path === undefined) {
            return { found: false, problem: "not-found" };
        }
        const version = await this.output(path, ["--version"]);
        if (version.problem) {
            return { found: true, path, problem: version.problem };
        }
        const number = AgySource.VERSION.exec(version.text)?.[1];
        if (number === undefined) {
            return { found: true, path, problem: "failed" };
        }
        const listed = await this.output(path, ["models"]);
        const models = listed.problem ? [] : AgyModels.parseList(listed.text);
        return { found: true, path, version: number, ...(models.length > 0 ? { models } : {}) };
    }

    private async find(value: string): Promise<string | undefined> {
        const command = await this.commands.find(value);
        return command?.kind === "program" ? command.path : undefined;
    }

    /** Runs the program and collects its standard output; only on success. */
    private output(path: string, args: string[]): Promise<{ text: string; problem?: AgyCommandProblem }> {
        const env = this.commands.environment;
        return new Promise((resolve) => {
            const tree = new ProcessTree(new CommandLauncher(env).spawnSpec([path, ...args]), {
                cwd: tmpdir(),
                env,
                stdio: ["ignore", "pipe", "ignore"],
            });
            let text = "";
            const timer = setTimeout(() => {
                void tree.kill();
                resolve({ text: "", problem: "timeout" });
            }, AgySource.CHECK_TIMEOUT_MS);
            tree.child.stdout?.on("data", (chunk: Buffer) => {
                text = (text + chunk.toString()).slice(0, AgySource.MAX_OUTPUT);
            });
            tree.child.on("error", () => {
                clearTimeout(timer);
                resolve({ text: "", problem: "failed" });
            });
            tree.child.once("close", (code) => {
                clearTimeout(timer);
                resolve(code === 0 ? { text } : { text: "", problem: "failed" });
            });
        });
    }
}
