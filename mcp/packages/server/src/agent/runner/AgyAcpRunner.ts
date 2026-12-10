import { randomUUID } from "crypto";
import { createLogger } from "../../logger";
import { PENFORGE_DAEMON_VERSION } from "../AgentConfig";
import { type AcpClientHandler, AcpConnection, AcpError, type AcpObject } from "../agy/AcpConnection";
import { AcpPromptContent } from "../agy/AcpPromptContent";
import { AcpTurnMapper } from "../agy/AcpTurnMapper";
import { AgyModels } from "../agy/AgyModels";
import { type AgyProcess, AgyProcesses, type AgyProcessStarter } from "../agy/AgyProcess";
import type { AgyTurnCommand, AgyTurnSource } from "../agy/AgySource";
import { AgyToolCall } from "../agy/AgyToolCall";
import type { ClaudeRunner, RunnerConversation, RunnerEvent, RunnerInput, RunnerOptions } from "./ClaudeRunner";
import { PENPOT_MCP_SERVER_NAME } from "./LocalCliRunner";

/** Settings of the `agy` runner. */
export interface AgyRunnerSettings {
    /** URL of the Penpot MCP endpoint the agent connects to */
    mcpUrl: string;
}

/**
 * Runner driving the Google Antigravity CLI over the Agent Client Protocol (`agy acp`).
 *
 * Each turn starts `agy acp` in the project folder, opens a session (resumed when the conversation
 * has one of `agy`) with the Penpot MCP endpoint of this daemon as its only client-given MCP server,
 * and sends one `session/prompt`. The system prompt goes into the session's
 * `_meta.antigravity.systemPrompt.append`, or ahead of the prompt for an agent without it. Updates
 * become the runner events of the Claude runners, and permission requests go to the turn's
 * {@link ToolPermissionHandler} with tool names in Claude Code's terms ({@link AgyToolCall}).
 *
 * `agy` approves some tool uses itself (reads and edits in the workspace, commands the user's own
 * `agy` rules allow); only the uses it escalates reach the handler. Session ids carry the prefix
 * {@link SESSION_PREFIX}, so that a conversation does not hand them to Claude, nor Claude's to `agy`.
 */
export class AgyAcpRunner implements ClaudeRunner {
    /** Prefix of the session ids this runner reports. */
    public static readonly SESSION_PREFIX = "agy:";

    public readonly kind = "agy-acp";
    private readonly running = new Map<string, AbortController>();

    /**
     * @param settings - where the Penpot MCP endpoint is
     * @param source - the `agy` program and model of each turn
     * @param processes - starts `agy`
     */
    constructor(
        private readonly settings: AgyRunnerSettings,
        private readonly source: AgyTurnSource,
        private readonly processes: AgyProcessStarter = new AgyProcesses()
    ) {}

    /**
     * Whether a session id is one of this runner.
     *
     * @param sessionId - a session id a turn reported
     */
    public static owns(sessionId: string | undefined): boolean {
        return sessionId?.startsWith(AgyAcpRunner.SESSION_PREFIX) === true;
    }

    public async *send(
        conversation: RunnerConversation,
        input: RunnerInput,
        opts: RunnerOptions
    ): AsyncIterable<RunnerEvent> {
        const mapper = new AcpTurnMapper(randomUUID());
        const abort = this.register(conversation.id, opts.signal);
        try {
            let command: AgyTurnCommand;
            try {
                command = await this.source.forTurn();
            } catch (error) {
                yield mapper.interrupted(AgyTurn.describe(error));
                return;
            }
            if (abort.signal.aborted) {
                yield mapper.interrupted("cancelled");
                return;
            }
            const args = [
                "acp",
                ...(opts.additionalDirectories ?? []).flatMap((directory) => ["--add-dir", directory]),
            ];
            let process: AgyProcess;
            try {
                process = this.processes.start(command, args, opts.cwd);
            } catch (error) {
                yield mapper.interrupted(AgyTurn.describe(error));
                return;
            }
            const turn = new AgyTurn(this.settings, command, opts, abort.signal, mapper, process);
            yield* turn.run(conversation, input);
        } finally {
            this.unregister(conversation.id, abort);
        }
    }

    public cancel(conversationId?: string): void {
        for (const [id, abort] of this.running) {
            if (conversationId === undefined || id === conversationId) {
                abort.abort();
            }
        }
    }

    private register(conversationId: string, signal: AbortSignal | undefined): AbortController {
        const abort = new AbortController();
        if (signal?.aborted) {
            abort.abort();
        } else {
            signal?.addEventListener("abort", () => abort.abort(), { once: true });
        }
        this.running.set(conversationId, abort);
        return abort;
    }

    private unregister(conversationId: string, abort: AbortController): void {
        if (this.running.get(conversationId) === abort) {
            this.running.delete(conversationId);
        }
    }
}

/**
 * Queue of the events of a turn, filled by the connection and drained by the runner.
 */
class TurnEvents {
    private readonly items: RunnerEvent[] = [];
    private wake: (() => void) | undefined;
    private ended = false;

    public push(...events: RunnerEvent[]): void {
        this.items.push(...events);
        this.wake?.();
    }

    public end(): void {
        this.ended = true;
        this.wake?.();
    }

    public async *drain(): AsyncIterable<RunnerEvent> {
        while (true) {
            const next = this.items.shift();
            if (next !== undefined) {
                yield next;
                continue;
            }
            if (this.ended) {
                return;
            }
            await new Promise<void>((resolve) => (this.wake = resolve));
            this.wake = undefined;
        }
    }
}

/**
 * One turn on an `agy acp` process: the session, the prompt and the agent's requests.
 */
class AgyTurn implements AcpClientHandler {
    private static readonly PROTOCOL_VERSION = 1;
    /** time the agent has to end a cancelled prompt before its process is killed */
    private static readonly CANCEL_GRACE_MS = 5000;

    private readonly logger = createLogger("AgyAcpRunner");
    private readonly events = new TurnEvents();
    private readonly connection: AcpConnection;
    private sessionId: string | undefined;
    /** whether `session/load` replays the history, whose updates are not part of this turn */
    private replaying = false;

    constructor(
        private readonly settings: AgyRunnerSettings,
        private readonly command: AgyTurnCommand,
        private readonly opts: RunnerOptions,
        private readonly signal: AbortSignal,
        private readonly mapper: AcpTurnMapper,
        private readonly process: AgyProcess
    ) {
        this.connection = new AcpConnection(process.stdout, process.stdin, this);
    }

    public static describe(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    /**
     * Runs the turn and streams its events; the last one is `done` or `error`.
     */
    public async *run(conversation: RunnerConversation, input: RunnerInput): AsyncIterable<RunnerEvent> {
        const onAbort = () => this.cancel();
        this.signal.addEventListener("abort", onAbort, { once: true });
        this.drive(conversation, input).then(
            (result) => this.events.push(this.mapper.finish(result)),
            (error) => {
                const reason = this.signal.aborted
                    ? "cancelled"
                    : (this.process.failure() ?? `agy stopped: ${AgyTurn.describe(error)}`);
                this.events.push(this.mapper.interrupted(reason));
            }
        );
        try {
            for await (const event of this.events.drain()) {
                yield event;
                if (event.kind === "done" || event.kind === "error") {
                    break;
                }
            }
        } finally {
            this.signal.removeEventListener("abort", onAbort);
            this.connection.close("the turn ended");
            this.events.end();
            // not awaited: the agent saves the session while it stops, after the turn is over
            void this.process.kill();
        }
    }

    public notification(method: string, params: AcpObject): void {
        if (method === "session/update" && !this.replaying && params.sessionId === this.sessionId) {
            this.events.push(...this.mapper.update(params.update));
        }
    }

    public async request(method: string, params: AcpObject): Promise<unknown> {
        if (method === "session/request_permission") {
            return this.permission(params);
        }
        throw new AcpError(AcpError.METHOD_NOT_FOUND, `${method} is not supported by Penforge`);
    }

    private async drive(conversation: RunnerConversation, input: RunnerInput): Promise<AcpObject> {
        const init = await this.connection.request("initialize", {
            protocolVersion: AgyTurn.PROTOCOL_VERSION,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: "penforge", version: PENFORGE_DAEMON_VERSION },
        });
        const capabilities: AcpObject = init.agentCapabilities ?? {};
        const takesSystemPrompt = capabilities._meta?.antigravity?.systemPrompt?.append === true;
        const headers = Object.entries(this.opts.mcpHeaders ?? {}).map(([name, value]) => ({ name, value }));
        const session = {
            cwd: this.opts.cwd,
            mcpServers: [{ type: "http", name: PENPOT_MCP_SERVER_NAME, url: this.settings.mcpUrl, headers }],
            _meta: {
                antigravity: {
                    // tools under their own names (`mcp_penpot_<tool>`), not behind `call_mcp_tool`
                    eagerMcpServers: [PENPOT_MCP_SERVER_NAME],
                    ...(takesSystemPrompt ? { systemPrompt: { append: this.opts.systemPromptAppend } } : {}),
                },
            },
        };
        this.sessionId = await this.openSession(conversation, capabilities, session);
        this.events.push({ kind: "session", sessionId: `${AgyAcpRunner.SESSION_PREFIX}${this.sessionId}` });
        await this.chooseModel(this.sessionId);
        if (this.signal.aborted) {
            return { stopReason: "cancelled" };
        }
        const prompt = AcpPromptContent.blocks(input, takesSystemPrompt ? undefined : this.opts.systemPromptAppend);
        return this.connection.request("session/prompt", { sessionId: this.sessionId, prompt });
    }

    /** Resumes the conversation's session when `agy` can, else opens a new one. */
    private async openSession(
        conversation: RunnerConversation,
        capabilities: AcpObject,
        session: AcpObject
    ): Promise<string> {
        const previous = conversation.resumeSessionId;
        if (AgyAcpRunner.owns(previous)) {
            const sessionId = previous!.slice(AgyAcpRunner.SESSION_PREFIX.length);
            const method = capabilities.sessionCapabilities?.resume
                ? "session/resume"
                : capabilities.loadSession
                  ? "session/load"
                  : undefined;
            if (method === undefined) {
                this.logger.info("agy cannot resume session %s; this turn starts a new one", sessionId);
            } else {
                this.replaying = method === "session/load";
                try {
                    await this.connection.request(method, { ...session, sessionId });
                    return sessionId;
                } catch (error) {
                    this.logger.warn(
                        "agy could not resume session %s (%s); this turn starts a new one",
                        sessionId,
                        AgyTurn.describe(error)
                    );
                } finally {
                    this.replaying = false;
                }
            }
        } else if (previous) {
            this.logger.info("Session %s is not one of agy; this turn starts a new one", previous);
        }
        const created = await this.connection.request("session/new", session);
        return String(created.sessionId);
    }

    /** Sets the model of the turn; when `agy` refuses every candidate, it keeps its own. */
    private async chooseModel(sessionId: string): Promise<void> {
        for (const modelId of AgyModels.candidates(this.command.model, this.opts.model)) {
            try {
                await this.connection.request("session/set_model", { sessionId, modelId });
                return;
            } catch (error) {
                this.logger.warn("agy did not take the model %s: %s", modelId, AgyTurn.describe(error));
            }
        }
    }

    /** Answers a permission request with the decision of the turn's permission handler. */
    private async permission(params: AcpObject): Promise<AcpObject> {
        const cancelled = { outcome: { outcome: "cancelled" } };
        if (this.signal.aborted) {
            return cancelled;
        }
        const call = AgyToolCall.from(params.toolCall ?? {});
        let allow: boolean;
        try {
            const decision = await this.opts.permissions.decide({
                toolName: call.toolName,
                input: call.input,
                signal: this.signal,
            });
            allow = decision.allow;
            if (!decision.allow) {
                // ACP has no place for the reason: the agent only learns that the use was refused
                this.logger.info("Refused %s to agy: %s", call.toolName, decision.message);
            }
        } catch (error) {
            this.logger.warn("Permission for %s failed: %s", call.toolName, AgyTurn.describe(error));
            allow = false;
        }
        if (this.signal.aborted) {
            return cancelled;
        }
        const options: AcpObject[] = Array.isArray(params.options) ? params.options : [];
        const kinds = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
        const option = kinds.map((kind) => options.find((candidate) => candidate.kind === kind)).find(Boolean);
        return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : cancelled;
    }

    /** Asks the agent to stop the prompt, and kills it when it does not in time. */
    private cancel(): void {
        if (this.sessionId === undefined) {
            void this.process.kill();
            this.connection.close("cancelled");
            return;
        }
        this.connection.notify("session/cancel", { sessionId: this.sessionId });
        setTimeout(() => {
            this.connection.close("cancelled");
            void this.process.kill();
        }, AgyTurn.CANCEL_GRACE_MS).unref();
    }
}
