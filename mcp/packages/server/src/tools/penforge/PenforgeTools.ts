import type { Tool } from "../../Tool";
import type { PenpotMcpServer } from "../../PenpotMcpServer";
import { CaptureNodeScreenshotTool } from "./CaptureNodeScreenshotTool";
import { GenerateCodeHintsTool } from "./GenerateCodeHintsTool";
import { GetNodePropertiesTool } from "./GetNodePropertiesTool";
import { GetPrototypeGraphTool } from "./GetPrototypeGraphTool";
import { OpenPublishTool } from "../../agent/publish/OpenPublishTool";
import { ListBoardsTool } from "./ListBoardsTool";
import { ListProjectFilesTool } from "./ListProjectFilesTool";
import { ReadProjectFileTool } from "./ReadProjectFileTool";
import { ListCanvasCommentsTool } from "./ListCanvasCommentsTool";
import { PenforgeOverviewTool } from "./PenforgeOverviewTool";
import { PenforgeSkillTool } from "./PenforgeSkillTool";
import { ResolveCanvasCommentTool } from "./ResolveCanvasCommentTool";
import { UpdateDesignNodeTool } from "./UpdateDesignNodeTool";
import { UpdatePrototypeTool } from "./UpdatePrototypeTool";
import { GetAnimationsTool } from "./GetAnimationsTool";
import { GetAnimationSpecTool } from "./GetAnimationSpecTool";
import { UpdateAnimationsTool } from "./UpdateAnimationsTool";
import { VisualQaTool } from "../../agent/qa/VisualQaTool";
import { TidyUpTool } from "../../agent/cleanup/TidyUpTool";
import { DesignSystemTool } from "../../agent/designsystem/conformance/DesignSystemTool";

/**
 * Factory of the Penforge typed MCP tools (architecture §6).
 */
export class PenforgeTools {
    /**
     * Names of the tools fixed by the architecture contract.
     */
    public static readonly CONTRACT_TOOL_NAMES = [
        "get_node_properties",
        "capture_node_screenshot",
        "update_design_node",
        "list_canvas_comments",
        "resolve_canvas_comment",
        "list_boards",
        "get_prototype_graph",
        "generate_code_hints",
    ] as const;

    /**
     * Creates all Penforge tools for the given server.
     *
     * @param mcpServer - the MCP server
     */
    public static create(mcpServer: PenpotMcpServer): Tool<any>[] {
        return [
            new PenforgeOverviewTool(mcpServer),
            new GetNodePropertiesTool(mcpServer),
            new CaptureNodeScreenshotTool(mcpServer),
            new UpdateDesignNodeTool(mcpServer),
            new ListCanvasCommentsTool(mcpServer),
            new ResolveCanvasCommentTool(mcpServer),
            new ListBoardsTool(mcpServer),
            new GetPrototypeGraphTool(mcpServer),
            // reads other files of the project, never changes them
            new ListProjectFilesTool(mcpServer),
            new ReadProjectFileTool(mcpServer),
            new GenerateCodeHintsTool(mcpServer),
            // W20: lets the AI chat open the Share panel
            new OpenPublishTool(mcpServer),
            // W18: visual QA for the AI chat; answers only while the Penforge daemon runs
            new VisualQaTool(mcpServer),
            // W17: tidy-up for the AI chat
            new TidyUpTool(mcpServer),
            // W27: prototype interactions and flows
            new UpdatePrototypeTool(mcpServer),
            // W30: the project's design system (inventory, missing items)
            new DesignSystemTool(mcpServer),
            // W32: layer animations and the animation spec for the build
            new GetAnimationsTool(mcpServer),
            new UpdateAnimationsTool(mcpServer),
            new GetAnimationSpecTool(mcpServer),
            // W40: full text of the bundled design skills
            new PenforgeSkillTool(mcpServer),
        ];
    }
}
