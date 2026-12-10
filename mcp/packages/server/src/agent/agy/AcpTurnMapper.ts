import type { RunnerEvent } from "../runner/ClaudeRunner";
import type { AcpObject } from "./AcpConnection";
import { AgyToolCall } from "./AgyToolCall";

/**
 * Mapper from the `session/update` notifications of one ACP prompt turn to runner events.
 *
 * Gives the chat what the Claude runners give it: the answer's text as it streams (the text of
 * separate agent messages joined by a blank line), each tool call as `running`, then `done` or
 * `error`, and plans as `TodoWrite` calls. Thoughts and session details are not shown.
 */
export class AcpTurnMapper {
    private readonly tools = new Map<string, AgyToolCall>();
    private text = "";
    private lastMessageId: string | undefined;
    private separatorPending = false;
    private planCount = 0;
    private finished = false;

    /**
     * @param messageId - id of the turn's assistant message, used for all its text events
     */
    constructor(public readonly messageId: string) {}

    /** Whether a `done` or `error` event was produced. */
    public get isFinished(): boolean {
        return this.finished;
    }

    /**
     * Maps one update.
     *
     * @param update - the `update` of a `session/update` notification
     */
    public update(update: AcpObject): RunnerEvent[] {
        switch (update?.sessionUpdate) {
            case "agent_message_chunk":
                return this.mapText(update);
            case "tool_call":
            case "tool_call_update":
                return this.mapTool(update);
            case "plan":
                return this.mapPlan(update);
            default:
                return [];
        }
    }

    /**
     * Builds the event that ends the turn from the result of `session/prompt`.
     *
     * @param result - `{stopReason, usage}`
     */
    public finish(result: AcpObject): RunnerEvent {
        this.finished = true;
        switch (result?.stopReason) {
            case "end_turn":
            case "max_tokens":
            case "max_turn_requests":
                return {
                    kind: "done",
                    messageId: this.messageId,
                    text: this.text,
                    usage: { inputTokens: result.usage?.inputTokens, outputTokens: result.usage?.outputTokens },
                };
            case "cancelled":
                return { kind: "error", message: "cancelled" };
            case "refusal":
                return { kind: "error", message: "The model refused to answer" };
            default:
                return { kind: "error", message: `agy stopped: ${String(result?.stopReason ?? "no reason")}` };
        }
    }

    /**
     * Builds the event that ends a turn that stopped without a result.
     *
     * @param reason - why the turn stopped
     */
    public interrupted(reason: string): RunnerEvent {
        this.finished = true;
        return { kind: "error", message: reason };
    }

    private mapText(update: AcpObject): RunnerEvent[] {
        const content = update.content;
        if (content?.type !== "text" || typeof content.text !== "string" || content.text.length === 0) {
            return [];
        }
        const messageId = typeof update.messageId === "string" ? update.messageId : undefined;
        const newMessage =
            messageId !== undefined && this.lastMessageId !== undefined && messageId !== this.lastMessageId;
        this.lastMessageId = messageId ?? this.lastMessageId;
        const separate = this.text.length > 0 && (this.separatorPending || newMessage);
        const chunk = separate ? `\n\n${content.text}` : content.text;
        this.separatorPending = false;
        this.text += chunk;
        return [{ kind: "text", messageId: this.messageId, text: chunk }];
    }

    private mapTool(update: AcpObject): RunnerEvent[] {
        const id = String(update.toolCallId ?? "");
        let call = this.tools.get(id);
        const events: RunnerEvent[] = [];
        if (!call) {
            call = AgyToolCall.from(update);
            this.tools.set(id, call);
            // text after a tool call is a new paragraph
            this.separatorPending = true;
            events.push({ kind: "tool", toolUseId: id, toolName: call.toolName, status: "running", input: call.input });
        }
        if (update.status === "completed") {
            events.push({ kind: "tool", toolUseId: id, toolName: call.toolName, status: "done" });
        } else if (update.status === "failed") {
            events.push({
                kind: "tool",
                toolUseId: id,
                toolName: call.toolName,
                status: "error",
                detail: AcpTurnMapper.contentText(update) || "The tool failed",
            });
        }
        return events;
    }

    private mapPlan(update: AcpObject): RunnerEvent[] {
        const entries: AcpObject[] = Array.isArray(update.entries) ? update.entries : [];
        const todos = entries.map((entry) => ({
            content: String(entry.content ?? ""),
            status: String(entry.status ?? ""),
        }));
        const id = `plan-${++this.planCount}`;
        return [
            { kind: "tool", toolUseId: id, toolName: "TodoWrite", status: "running", input: { todos } },
            { kind: "tool", toolUseId: id, toolName: "TodoWrite", status: "done" },
        ];
    }

    /** Text of a tool call's content, or of its raw output. */
    private static contentText(update: AcpObject): string {
        const parts: AcpObject[] = Array.isArray(update.content) ? update.content : [];
        const text = parts
            .map((part) => (part?.type === "content" && part.content?.type === "text" ? part.content.text : ""))
            .filter((value): value is string => typeof value === "string" && value.length > 0)
            .join("\n");
        if (text) {
            return text;
        }
        const raw = update.rawOutput;
        if (typeof raw === "string") {
            return raw;
        }
        return typeof raw?.output === "string" ? raw.output : typeof raw?.error === "string" ? raw.error : "";
    }
}
