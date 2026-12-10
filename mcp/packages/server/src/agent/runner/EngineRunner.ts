import type { AiEngine } from "@penpot/mcp-common";
import { AgyAcpRunner } from "./AgyAcpRunner";
import type { ClaudeRunner, RunnerConversation, RunnerEvent, RunnerInput, RunnerOptions } from "./ClaudeRunner";

/** Holder of the engine the user chose. */
export interface EngineSetting {
    readonly current: { readonly engine: AiEngine };
}

/**
 * Runner of the engine the user chose (Settings > AI): Claude Code, or the Antigravity CLI.
 *
 * The choice is read at the start of every turn. A session of one engine is never handed to the
 * other: such a turn starts a new session.
 */
export class EngineRunner implements ClaudeRunner {
    /**
     * @param claude - runs turns on Claude Code
     * @param agy - runs turns on `agy`
     * @param setting - the engine in force
     */
    constructor(
        private readonly claude: ClaudeRunner,
        private readonly agy: AgyAcpRunner,
        private readonly setting: EngineSetting
    ) {}

    /** Kind of the runner of the engine in force. */
    public get kind(): string {
        return this.runner().kind;
    }

    public send(conversation: RunnerConversation, input: RunnerInput, opts: RunnerOptions): AsyncIterable<RunnerEvent> {
        const runner = this.runner();
        const resumable = AgyAcpRunner.owns(conversation.resumeSessionId) === (runner === this.agy);
        return runner.send(resumable ? conversation : { id: conversation.id }, input, opts);
    }

    public cancel(conversationId?: string): void {
        this.claude.cancel(conversationId);
        this.agy.cancel(conversationId);
    }

    private runner(): ClaudeRunner {
        return this.setting.current.engine === "agy" ? this.agy : this.claude;
    }
}
