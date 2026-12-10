import type { Readable, Writable } from "stream";
import { createLogger } from "../../logger";
import { CommandLauncher } from "../process/CommandLauncher";
import { ProcessTree } from "../process/ProcessTree";
import type { AgyTurnCommand } from "./AgySource";

/** `agy acp` process of one turn. */
export interface AgyProcess {
    /** what the agent reads */
    readonly stdin: Writable;
    /** what the agent writes */
    readonly stdout: Readable;
    /** Ends the process and its descendants (shell commands, MCP servers it started). */
    kill(): Promise<void>;
    /** Gets why the process did not start, if so. */
    failure(): string | undefined;
}

/** Starter of `agy acp` processes. */
export interface AgyProcessStarter {
    /**
     * Starts `agy` with arguments.
     *
     * @param command - the program, model and environment of the turn
     * @param args - arguments (`acp`, its flags)
     * @param cwd - working directory (the project folder)
     */
    start(command: AgyTurnCommand, args: string[], cwd: string): AgyProcess;
}

/**
 * Starter of real `agy` processes, each the root of a process tree that is killed as a whole.
 */
export class AgyProcesses implements AgyProcessStarter {
    /** time `agy` has to save its session and exit once its input ends */
    private static readonly CLOSE_GRACE_MS = 2000;

    private readonly logger = createLogger("AgyProcesses");

    public start(command: AgyTurnCommand, args: string[], cwd: string): AgyProcess {
        const spec = new CommandLauncher(command.env).spawnSpec([command.path, ...args]);
        const tree = new ProcessTree(spec, { cwd, env: command.env, stdio: ["pipe", "pipe", "pipe"] });
        let startError: Error | undefined;
        tree.child.on("error", (error) => (startError = error));
        tree.child.stderr?.on("data", (data) => this.logger.debug("agy stderr: %s", String(data).trimEnd()));
        return {
            stdin: tree.child.stdin!,
            stdout: tree.child.stdout!,
            kill: async () => {
                // the end of its input lets `agy` save the session before it exits; then the tree goes
                tree.child.stdin?.end();
                const timer = new Promise<void>((resolve) => setTimeout(resolve, AgyProcesses.CLOSE_GRACE_MS).unref());
                await Promise.race([tree.waitForExit(), timer]);
                await tree.kill();
            },
            failure: () => startError && `Could not start agy: ${startError.message}`,
        };
    }
}
