import { createInterface } from "readline";
import type { Readable, Writable } from "stream";
import { createLogger } from "../../logger";

/** Loosely typed JSON-RPC parameters or result. */
export type AcpObject = Record<string, any>;

/**
 * Receiver of what the agent sends on its own: notifications and requests to the client.
 */
export interface AcpClientHandler {
    /**
     * Handles a notification.
     *
     * @param method - e.g. `session/update`
     * @param params - its parameters
     */
    notification(method: string, params: AcpObject): void;

    /**
     * Answers a request of the agent.
     *
     * @param method - e.g. `session/request_permission`
     * @param params - its parameters
     * @returns the result
     * @throws AcpError to answer with an error
     */
    request(method: string, params: AcpObject): Promise<unknown>;
}

/**
 * Error of a JSON-RPC call: one the agent answered with, or one the client answers with.
 */
export class AcpError extends Error {
    /** JSON-RPC code of an unknown method */
    public static readonly METHOD_NOT_FOUND = -32601;

    constructor(
        public readonly code: number,
        message: string
    ) {
        super(message);
        this.name = "AcpError";
    }
}

/**
 * Client end of an Agent Client Protocol connection: JSON-RPC 2.0, one message per line, over the
 * standard streams of the agent.
 */
export class AcpConnection {
    private readonly logger = createLogger("AcpConnection");
    private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    private nextId = 1;
    private closedReason: string | null = null;

    /**
     * @param input - what the agent writes (its standard output)
     * @param output - what the agent reads (its standard input)
     * @param handler - receives the agent's notifications and requests
     */
    constructor(
        input: Readable,
        private readonly output: Writable,
        private readonly handler: AcpClientHandler
    ) {
        output.on("error", () => this.close("the agent stopped reading"));
        const lines = createInterface({ input });
        lines.on("line", (line) => this.receive(line));
        lines.on("close", () => this.close("the agent stopped"));
    }

    /**
     * Calls a method of the agent.
     *
     * @param method - the method
     * @param params - its parameters
     * @returns the result
     * @throws AcpError when the agent answers with an error, Error when the connection closes first
     */
    public request<T = AcpObject>(method: string, params: AcpObject): Promise<T> {
        if (this.closedReason !== null) {
            return Promise.reject(new Error(this.closedReason));
        }
        const id = this.nextId++;
        return new Promise<T>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.write({ jsonrpc: "2.0", id, method, params });
        });
    }

    /**
     * Sends a notification to the agent.
     *
     * @param method - the method
     * @param params - its parameters
     */
    public notify(method: string, params: AcpObject): void {
        if (this.closedReason === null) {
            this.write({ jsonrpc: "2.0", method, params });
        }
    }

    /**
     * Fails the calls that wait for an answer; later calls fail at once.
     *
     * @param reason - why the connection ends
     */
    public close(reason: string): void {
        if (this.closedReason !== null) {
            return;
        }
        this.closedReason = reason;
        for (const { reject } of this.pending.values()) {
            reject(new Error(reason));
        }
        this.pending.clear();
    }

    private receive(line: string): void {
        if (line.trim().length === 0) {
            return;
        }
        let message: AcpObject;
        try {
            message = JSON.parse(line);
        } catch {
            this.logger.debug("Ignoring a line that is not JSON: %s", line.slice(0, 200));
            return;
        }
        if (typeof message.method === "string") {
            if (message.id === undefined || message.id === null) {
                this.handler.notification(message.method, message.params ?? {});
            } else {
                void this.answer(message.id, message.method, message.params ?? {});
            }
            return;
        }
        const call = this.pending.get(message.id);
        if (!call) {
            return;
        }
        this.pending.delete(message.id);
        if (message.error) {
            call.reject(new AcpError(Number(message.error.code), String(message.error.message ?? "error")));
        } else {
            call.resolve(message.result ?? {});
        }
    }

    private async answer(id: unknown, method: string, params: AcpObject): Promise<void> {
        try {
            const result = await this.handler.request(method, params);
            this.write({ jsonrpc: "2.0", id, result: result ?? null });
        } catch (error) {
            const code = error instanceof AcpError ? error.code : -32603;
            const message = error instanceof Error ? error.message : String(error);
            this.write({ jsonrpc: "2.0", id, error: { code, message } });
        }
    }

    private write(message: AcpObject): void {
        if (this.closedReason === null && this.output.writable) {
            this.output.write(`${JSON.stringify(message)}\n`);
        }
    }
}
