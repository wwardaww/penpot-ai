import { PENPOT_MCP_SERVER_NAME } from "../runner/LocalCliRunner";
import type { AcpObject } from "./AcpConnection";

/** Claude Code tools that `agy` tools translate to by their input. */
type ClaudeFileOrShellTool = "Read" | "Write" | "Edit" | "Bash" | "LS" | "Grep" | "Glob" | "WebFetch";

/**
 * Tool call of `agy`, named as Claude Code names its tools.
 *
 * The daemon's permission policy, the tool filters of the workflows and the chat speak of Claude
 * Code's tools (`Read`, `Write`, `Bash`, `mcp__penpot__<tool>`). A tool call that `agy acp` reports
 * (its own name, input fields and ACP `kind`) is translated here, so that they apply unchanged.
 * A tool without a counterpart keeps the name `agy` gives it.
 */
export class AgyToolCall {
    private static readonly PENPOT_PREFIX = `mcp_${PENPOT_MCP_SERVER_NAME}_`;
    private static readonly PATH_FIELDS = ["Path", "AbsolutePath", "TargetFile", "File", "path", "file_path"];
    /** `agy` tools by name: their Claude Code name and how their input reads */
    private static readonly NAMES: Readonly<Partial<Record<string, ClaudeFileOrShellTool>>> = {
        read_file: "Read",
        view_file: "Read",
        write_file: "Write",
        edit_file: "Edit",
        replace_file_content: "Edit",
        multi_replace_file_content: "Edit",
        delete_file: "Write",
        run_command: "Bash",
        list_dir: "LS",
        grep_search: "Grep",
        find_by_name: "Glob",
    };
    /** ACP kinds of tools `agy` names otherwise */
    private static readonly KINDS: Readonly<Partial<Record<string, ClaudeFileOrShellTool>>> = {
        read: "Read",
        edit: "Write",
        delete: "Write",
        move: "Write",
        execute: "Bash",
        fetch: "WebFetch",
    };

    private constructor(
        /** id of the call in its session */
        public readonly id: string,
        /** the name in Claude Code's terms */
        public readonly toolName: string,
        /** the input in Claude Code's terms */
        public readonly input: Record<string, unknown>
    ) {}

    /**
     * Translates a tool call of a `tool_call` update or a permission request.
     *
     * @param toolCall - the ACP tool call
     */
    public static from(toolCall: AcpObject): AgyToolCall {
        const id = String(toolCall.toolCallId ?? "");
        const name = typeof toolCall.name === "string" ? toolCall.name : "";
        const raw: AcpObject = AgyToolCall.object(toolCall.rawInput ?? toolCall.args);
        if (name.startsWith(AgyToolCall.PENPOT_PREFIX)) {
            const { toolSummary: _summary, ...input } = raw;
            return new AgyToolCall(id, AgyToolCall.penpot(name.slice(AgyToolCall.PENPOT_PREFIX.length)), input);
        }
        if (name === "call_mcp_tool" && raw.ServerName === PENPOT_MCP_SERVER_NAME && typeof raw.ToolName === "string") {
            return new AgyToolCall(id, AgyToolCall.penpot(raw.ToolName), AgyToolCall.object(raw.Arguments));
        }
        if (name === "search_web") {
            return new AgyToolCall(id, "WebSearch", { query: String(raw.query ?? raw.Query ?? "") });
        }
        if (name === "read_url_content" || name === "execute_url") {
            return new AgyToolCall(id, "WebFetch", { url: String(raw.Url ?? raw.url ?? toolCall.title ?? "") });
        }
        if (name === "update_steps") {
            return new AgyToolCall(id, "TodoWrite", raw);
        }
        if (name === "ask_question") {
            return new AgyToolCall(id, "AskUserQuestion", raw);
        }
        const claudeName = AgyToolCall.NAMES[name] ?? AgyToolCall.KINDS[String(toolCall.kind ?? "")];
        if (claudeName === undefined) {
            return new AgyToolCall(id, name || String(toolCall.title ?? "tool"), raw);
        }
        if (claudeName === "Bash") {
            return new AgyToolCall(id, "Bash", {
                command: String(raw.CommandLine ?? raw.command ?? toolCall.title ?? ""),
            });
        }
        if (claudeName === "WebFetch") {
            return new AgyToolCall(id, "WebFetch", { url: String(raw.Url ?? raw.url ?? toolCall.title ?? "") });
        }
        const path = AgyToolCall.path(raw, toolCall);
        const field = claudeName === "LS" || claudeName === "Grep" || claudeName === "Glob" ? "path" : "file_path";
        const input: Record<string, unknown> = path === undefined ? {} : { [field]: path };
        if (claudeName === "Write" && typeof raw.Content === "string") {
            input.content = raw.Content;
        }
        return new AgyToolCall(id, claudeName, input);
    }

    private static penpot(tool: string): string {
        return `mcp__${PENPOT_MCP_SERVER_NAME}__${tool}`;
    }

    /** The first path of the input, else of the call's locations. */
    private static path(raw: AcpObject, toolCall: AcpObject): string | undefined {
        for (const field of AgyToolCall.PATH_FIELDS) {
            if (typeof raw[field] === "string" && raw[field].length > 0) {
                return raw[field];
            }
        }
        const location = Array.isArray(toolCall.locations) ? toolCall.locations[0] : undefined;
        return typeof location?.path === "string" ? location.path : undefined;
    }

    /** An object input; a JSON text is read, anything else is no input. */
    private static object(value: unknown): AcpObject {
        if (typeof value === "string") {
            try {
                return AgyToolCall.object(JSON.parse(value));
            } catch {
                return {};
            }
        }
        return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as AcpObject) : {};
    }
}
