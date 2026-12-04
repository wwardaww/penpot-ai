import { Tool } from "../../Tool";
import type { ToolResponse } from "../../ToolResponse";
import type { PenpotMcpServer } from "../../PenpotMcpServer";
import { PenforgePluginTool } from "./PenforgePluginTool";

/**
 * Arguments of {@link ListProjectFilesTool}.
 */
export class ListProjectFilesArgs {
    static schema = {
        sessionId: Tool.SESSION_ID_SCHEMA,
    };

    sessionId?: string;
}

/**
 * Lists the Penpot files of the open file's project, so Claude can find a file the user names.
 */
export class ListProjectFilesTool extends PenforgePluginTool<ListProjectFilesArgs> {
    constructor(mcpServer: PenpotMcpServer) {
        super(mcpServer, ListProjectFilesArgs.schema);
    }

    public getToolName(): string {
        return "list_project_files";
    }

    public getToolDescription(): string {
        return (
            "Lists the Penpot files of the project the open file belongs to as JSON: " +
            "`{projectId, projectName, openFileId, files: [{id, name, modifiedAt, open?}]}`. " +
            "Use it when the user points to another file of the project by name (for example " +
            '"the admin design"), then read that file with `read_project_file`.'
        );
    }

    protected async executeCore(args: ListProjectFilesArgs): Promise<ToolResponse> {
        const data = await this.callPlugin("listProjectFiles", {}, args.sessionId);
        return PenforgePluginTool.json(data);
    }
}
