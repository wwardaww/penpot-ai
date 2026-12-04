import { z } from "zod";
import { Tool } from "../../Tool";
import { TextResponse } from "../../ToolResponse";
import type { ToolResponse } from "../../ToolResponse";
import type { PenpotMcpServer } from "../../PenpotMcpServer";
import { PenforgePluginTool } from "./PenforgePluginTool";
import { PenforgeSchemas } from "./PenforgeSchemas";

/**
 * Arguments of {@link ReadProjectFileTool}.
 */
export class ReadProjectFileArgs {
    static schema = {
        fileId: z
            .string()
            .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "fileId must be a UUID")
            .describe("Id of the file to read (from `list_project_files`)."),
        pageId: PenforgeSchemas.PAGE_ID.optional().describe(
            "Page whose layers to read. Omit for the overview of the whole file."
        ),
        nodeId: PenforgeSchemas.NODE_ID.optional().describe(
            "Layer of `pageId` to start from (a board, say). Omit for the page's top-level layers."
        ),
        depth: z
            .number()
            .int()
            .min(1)
            .max(8)
            .optional()
            .describe("Levels of the layer tree to read with `pageId` (default 3)."),
        sessionId: Tool.SESSION_ID_SCHEMA,
    };

    fileId!: string;

    pageId?: string;

    nodeId?: string;

    depth?: number;

    sessionId?: string;
}

/**
 * Reads another Penpot file of the project without opening or changing it.
 */
export class ReadProjectFileTool extends PenforgePluginTool<ReadProjectFileArgs> {
    /** Most characters of one answer; the rest is cut with a note. */
    public static readonly MAX_CHARS = 60_000;

    constructor(mcpServer: PenpotMcpServer) {
        super(mcpServer, ReadProjectFileArgs.schema);
    }

    public getToolName(): string {
        return "read_project_file";
    }

    public getToolDescription(): string {
        return (
            "Reads another Penpot file of the project as JSON, read-only: it never opens or " +
            "changes that file (the other Penpot tools work on the open file only; never try to " +
            "change the read file). Without `pageId`: the overview `{id, name, pages: [{id, name, boards}], " +
            "components, colors, typographies, tokens: {sets, tokens, themes}}`. With `pageId`: the " +
            "layer tree of that page `{layers: [{id, name, type, x, y, width, height, fills, text, " +
            "font, layout, componentId, children}]}`, from `nodeId` when given, `depth` levels deep. " +
            "Lists stop at fixed limits; `truncated` gives the full sizes. Read the overview first, " +
            "then the boards you need. Find file ids with `list_project_files`."
        );
    }

    protected async executeCore(args: ReadProjectFileArgs): Promise<ToolResponse> {
        const params = {
            fileId: args.fileId,
            ...(args.pageId ? { pageId: args.pageId } : {}),
            ...(args.nodeId ? { nodeId: args.nodeId } : {}),
            ...(args.depth !== undefined ? { depth: args.depth } : {}),
        };
        const data = await this.callPlugin("readProjectFile", params, args.sessionId);
        return ReadProjectFileTool.capped(JSON.stringify(data ?? null));
    }

    /**
     * Cuts an answer longer than {@link MAX_CHARS} and says how to read less at once.
     *
     * @param text - the JSON answer
     */
    public static capped(text: string): TextResponse {
        if (text.length <= ReadProjectFileTool.MAX_CHARS) {
            return new TextResponse(text);
        }
        return new TextResponse(
            `${text.slice(0, ReadProjectFileTool.MAX_CHARS)}\n…(cut at ${ReadProjectFileTool.MAX_CHARS} of ` +
                `${text.length} characters: read one page or one board, or a lower depth)`
        );
    }
}
