import { createInterface } from "readline";
import { PassThrough } from "stream";
import type { AcpObject } from "../AcpConnection";
import type { AgyProcess, AgyProcessStarter } from "../AgyProcess";
import type { AgyTurnCommand } from "../AgySource";

/** Message the fake agent received from the client. */
export interface ReceivedMessage {
    method: string;
    params: AcpObject;
}

/** Behavior of the fake agent for one `session/prompt`. */
export interface FakePrompt {
    /**
     * Plays the prompt.
     *
     * @param agent - the agent, to send updates and requests
     * @param sessionId - the session of the prompt
     * @returns the result of `session/prompt`
     */
    play(agent: FakeAcpAgent, sessionId: string): Promise<AcpObject>;
}

/** Default prompt: two text chunks, then the end of the turn. */
export class GreetingPrompt implements FakePrompt {
    public async play(agent: FakeAcpAgent, sessionId: string): Promise<AcpObject> {
        agent.update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
        agent.update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } });
        agent.update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } });
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } };
    }
}

/**
 * In-memory ACP agent that answers like `agy acp` (tests of the `agy` runner).
 */
export class FakeAcpAgent {
    /** what the agent reads */
    public readonly stdin = new PassThrough();
    /** what the agent writes */
    public readonly stdout = new PassThrough();
    /** requests and notifications of the client, oldest first */
    public readonly received: ReceivedMessage[] = [];
    /** `agentCapabilities` of `initialize` */
    public capabilities: AcpObject = {
        loadSession: true,
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { resume: {}, load: {} },
        mcpCapabilities: { http: true },
        _meta: { antigravity: { systemPrompt: { append: true } } },
    };
    /** methods that fail, with their error message */
    public readonly failing = new Map<string, string>();
    /** behavior of `session/prompt` */
    public prompt: FakePrompt = new GreetingPrompt();
    public killed = false;

    private readonly answers = new Map<number, (result: AcpObject) => void>();
    private nextRequestId = 1;
    private sessions = 0;
    private cancelled: (() => void) | undefined;

    constructor() {
        createInterface({ input: this.stdin }).on("line", (line) => void this.receive(JSON.parse(line)));
    }

    /** Messages of one method. */
    public messages(method: string): AcpObject[] {
        return this.received.filter((message) => message.method === method).map((message) => message.params);
    }

    /** Sends a `session/update`. */
    public update(sessionId: string, update: AcpObject): void {
        this.write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
    }

    /** Sends a request to the client and waits for its result. */
    public request(method: string, params: AcpObject): Promise<AcpObject> {
        const id = this.nextRequestId++;
        return new Promise((resolve) => {
            this.answers.set(id, resolve);
            this.write({ jsonrpc: "2.0", id, method, params });
        });
    }

    /** Resolves once the client sends `session/cancel`. */
    public waitForCancel(): Promise<void> {
        return new Promise((resolve) => (this.cancelled = resolve));
    }

    /** Ends the agent as if its process died. */
    public die(): void {
        this.stdout.end();
    }

    private async receive(message: AcpObject): Promise<void> {
        if (message.method === undefined) {
            this.answers.get(message.id)?.(message.result ?? { error: message.error });
            return;
        }
        this.received.push({ method: message.method, params: message.params });
        if (message.id === undefined) {
            if (message.method === "session/cancel") {
                this.cancelled?.();
            }
            return;
        }
        const failure = this.failing.get(message.method);
        if (failure !== undefined) {
            this.write({ jsonrpc: "2.0", id: message.id, error: { code: -32002, message: failure } });
            return;
        }
        this.write({ jsonrpc: "2.0", id: message.id, result: await this.result(message.method, message.params) });
    }

    private async result(method: string, params: AcpObject): Promise<AcpObject> {
        switch (method) {
            case "initialize":
                return { protocolVersion: 1, agentCapabilities: this.capabilities };
            case "session/new":
                return { sessionId: `s${++this.sessions}` };
            case "session/load":
                // the history comes again before the reply
                this.update(params.sessionId, {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "old answer" },
                });
                return {};
            case "session/prompt":
                return this.prompt.play(this, params.sessionId);
            default:
                return {};
        }
    }

    private write(message: AcpObject): void {
        if (this.stdout.writable) {
            this.stdout.write(`${JSON.stringify(message)}\n`);
        }
    }
}

/**
 * Starter that connects the `agy` runner to a {@link FakeAcpAgent}.
 */
export class FakeAgyProcesses implements AgyProcessStarter {
    /** the starts, oldest first */
    public readonly started: { command: AgyTurnCommand; args: string[]; cwd: string }[] = [];

    /**
     * @param agent - the agent of the next start; a test replaces it between turns
     */
    constructor(public agent: FakeAcpAgent = new FakeAcpAgent()) {}

    public start(command: AgyTurnCommand, args: string[], cwd: string): AgyProcess {
        this.started.push({ command, args, cwd });
        const agent = this.agent;
        return {
            stdin: agent.stdin,
            stdout: agent.stdout,
            kill: async () => {
                agent.killed = true;
            },
            failure: () => undefined,
        };
    }
}
