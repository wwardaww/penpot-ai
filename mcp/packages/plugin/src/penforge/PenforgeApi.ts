import { NodeLocator } from "./locate.ts";
import { LocalTokenResolver, NodeMutator } from "./mutate.ts";
import { NodeSerializer } from "./serialize.ts";
import type { JsonObject } from "./serialize.ts";
import { CommentService } from "./comments.ts";
import { PrototypeReader } from "./prototype.ts";
import { PrototypeWriter } from "./prototype-write.ts";
import { ScreenshotCapturer } from "./screenshot.ts";
import { AnimationExporter } from "./animations-export.ts";
import { AnimationWriter } from "./animations-write.ts";
import type { ScreenshotFormat } from "./screenshot.ts";
import { ProjectFileReader } from "./projectFiles.ts";
import type { ReadFileOptions } from "./projectFiles.ts";

/**
 * Plugin-side entry points of the Penforge typed MCP tools.
 *
 * Exposed to `execute_code` as `penpotUtils.penforge`. Each server tool calls exactly one method
 * with a single JSON parameter object and returns its result unchanged. All methods read the
 * global `penpot` API at call time.
 */
export class PenforgeApi {
    private static api(): any {
        return penpot;
    }

    private static locator(): NodeLocator {
        return new NodeLocator(PenforgeApi.api());
    }

    /**
     * Returns the property snapshot of a node.
     *
     * @param params - `nodeId`, optional `depth` (levels serialized in full, default 1) and optional
     *   `childOffset`/`childLimit` (one page of direct children; all of them when `childLimit` is unset)
     */
    public static getNodeProperties(params: {
        nodeId: string;
        depth?: number;
        childOffset?: number;
        childLimit?: number;
    }): JsonObject {
        const located = PenforgeApi.locator().require(params.nodeId);
        const page =
            params.childLimit === undefined ? undefined : { offset: params.childOffset, limit: params.childLimit };
        return {
            pageId: located.page.id,
            ...NodeSerializer.serializeNode(located.shape, params.depth ?? 1, page),
        };
    }

    /**
     * Captures a raster image of a node, the selection or the page.
     *
     * @param params - `target` (node id, "selection" or "page"), `scale`, `format`
     */
    public static captureNodeScreenshot(params: {
        target: string;
        scale?: number;
        format?: ScreenshotFormat;
    }): Promise<JsonObject> {
        const capturer = new ScreenshotCapturer(PenforgeApi.api(), PenforgeApi.locator());
        return capturer.capture(params.target, params.scale ?? 2, params.format ?? "png");
    }

    /**
     * Applies whitelisted mutations to a node in one undo step and returns the new snapshot.
     *
     * @param params - `nodeId` and `mutations`
     */
    public static async updateDesignNode(params: {
        nodeId: string;
        mutations: Record<string, unknown>;
    }): Promise<JsonObject> {
        // reject bad input before touching the page or the undo stack
        NodeMutator.validate(params.mutations);
        const p = PenforgeApi.api();
        const located = await PenforgeApi.locator().requireOnActivePage(params.nodeId);
        const mutator = new NodeMutator(new LocalTokenResolver(p));
        const history = p.history;
        const blockId = history && typeof history.undoBlockBegin === "function" ? history.undoBlockBegin() : undefined;
        let applied: string[];
        try {
            applied = mutator.apply(located.shape, params.mutations as Record<string, any>);
        } finally {
            if (blockId !== undefined) {
                history.undoBlockFinish(blockId);
            }
        }
        const shape: any = located.shape;
        if (typeof shape.waitForLayoutUpdate === "function") {
            await shape.waitForLayoutUpdate();
        }
        const fresh = located.page.getShapeById(params.nodeId) ?? located.shape;
        return {
            applied,
            undoGrouped: blockId !== undefined,
            node: { pageId: located.page.id, ...NodeSerializer.serializeNode(fresh, 1) },
        };
    }

    /**
     * Lists canvas comment threads.
     *
     * @param params - optional `pageId`, `status` ("unresolved" or "all")
     */
    public static listCanvasComments(params: {
        pageId?: string;
        status?: "unresolved" | "all";
    }): Promise<JsonObject[]> {
        const service = new CommentService(PenforgeApi.api(), PenforgeApi.locator());
        return service.list(params.pageId, params.status ?? "unresolved");
    }

    /**
     * Resolves a comment thread, optionally replying with a note first.
     *
     * @param params - `threadId` and optional `resolutionNote`
     */
    public static resolveCanvasComment(params: { threadId: string; resolutionNote?: string }): Promise<JsonObject> {
        const service = new CommentService(PenforgeApi.api(), PenforgeApi.locator());
        return service.resolve(params.threadId, params.resolutionNote);
    }

    /**
     * Lists the top-level boards of one page or of all pages.
     *
     * @param params - optional `pageId`
     */
    public static listBoards(params: { pageId?: string }): JsonObject[] {
        const locator = PenforgeApi.locator();
        const pages = params.pageId ? [locator.page(params.pageId)] : locator.pages();
        return new PrototypeReader().listBoards(pages);
    }

    /**
     * Returns pages, flows, boards and board-to-board navigation edges of the file.
     */
    public static getPrototypeGraph(): JsonObject {
        return new PrototypeReader().graph(PenforgeApi.locator().pages());
    }

    /**
     * Creates, updates and removes prototype interactions and flows of one page in one undo step.
     *
     * The page is the page of the first referenced node (or `pageId`, or the current page); it is
     * opened first because writes only work on the active page. Every operation is checked before
     * the first change, so an error leaves the file untouched.
     *
     * @param params - `operations` and optional `pageId`
     */
    public static async updatePrototype(params: { operations: unknown; pageId?: string }): Promise<JsonObject> {
        PrototypeWriter.validate(params.operations);
        const operations = params.operations;
        const p = PenforgeApi.api();
        const locator = PenforgeApi.locator();
        const firstId = PrototypeWriter.referencedIds(operations)[0];
        let pageId = params.pageId;
        if (firstId !== undefined) {
            const page = locator.require(firstId).page;
            if (pageId !== undefined && pageId !== page.id) {
                throw new Error(`Node ${firstId} is not on page ${pageId}`);
            }
            pageId = page.id;
        }
        if (pageId !== undefined && p.currentPage?.id !== pageId) {
            await p.openPage(locator.page(pageId));
        }
        const page = p.currentPage;
        if (!page) {
            throw new Error("No page is open");
        }
        const writer = new PrototypeWriter(page);
        const bound = writer.bind(operations);
        const history = p.history;
        const blockId = history && typeof history.undoBlockBegin === "function" ? history.undoBlockBegin() : undefined;
        let results: JsonObject[];
        try {
            results = PrototypeWriter.run(bound);
        } finally {
            if (blockId !== undefined) {
                history.undoBlockFinish(blockId);
            }
        }
        return { pageId: page.id, undoGrouped: blockId !== undefined, results, graph: writer.graph() };
    }

    /**
     * Lists the animated layers (W31 specs) of some nodes and what is inside them, of a board, or
     * of a page (the current page by default).
     *
     * @param params - optional `nodeIds`, `boardId` or `pageId`
     */
    public static getAnimations(params: { nodeIds?: string[]; boardId?: string; pageId?: string }): JsonObject {
        const p = PenforgeApi.api();
        return new AnimationExporter(PenforgeApi.locator()).layers(params ?? {}, p.currentPage ?? null);
    }

    /**
     * Sets, updates and removes animation specs of layers of one page in one undo step (W32).
     *
     * The page is the page of the first referenced node; it is opened first because writes only
     * work on the active page. Every operation is checked and every resulting spec validated
     * before the first change, so an error leaves the file untouched.
     *
     * @param params - `operations`
     */
    public static async updateAnimations(params: { operations: unknown }): Promise<JsonObject> {
        AnimationWriter.validate(params.operations);
        const operations = params.operations;
        const p = PenforgeApi.api();
        const locator = PenforgeApi.locator();
        const page = locator.require(AnimationWriter.referencedIds(operations)[0]).page;
        if (p.currentPage?.id !== page.id) {
            await p.openPage(page);
        }
        const active = p.currentPage;
        if (!active) {
            throw new Error("No page is open");
        }
        const writer = new AnimationWriter(active);
        writer.prepare(operations);
        const history = p.history;
        const blockId = history && typeof history.undoBlockBegin === "function" ? history.undoBlockBegin() : undefined;
        let results: JsonObject[];
        try {
            results = writer.write();
        } finally {
            if (blockId !== undefined) {
                history.undoBlockFinish(blockId);
            }
        }
        return { pageId: active.id, undoGrouped: blockId !== undefined, results };
    }

    /**
     * Returns the animation spec of the whole file for the build (architecture §6
     * `get_animation_spec`, without the `map.json` hints the server adds).
     */
    public static getAnimationSpec(): JsonObject {
        const file: any = PenforgeApi.api().currentFile;
        return new AnimationExporter(PenforgeApi.locator()).spec({
            id: file?.id ?? null,
            name: file?.name ?? null,
        });
    }

    /**
     * Generates HTML markup and CSS for a node.
     *
     * @param params - `nodeId`
     */
    public static async generateCodeHints(params: { nodeId: string }): Promise<JsonObject> {
        const p = PenforgeApi.api();
        // code generation reads the active page
        const located = await PenforgeApi.locator().requireOnActivePage(params.nodeId);
        const shapes = [located.shape];
        const html = p.generateMarkup(shapes, { type: "html" });
        const css = p.generateStyle(shapes, { type: "css", withPrelude: true, includeChildren: true });
        let fontFaces: string | null = null;
        if (typeof p.generateFontFaces === "function") {
            fontFaces = await p.generateFontFaces(shapes);
        }
        return {
            nodeId: located.shape.id,
            name: located.shape.name,
            type: located.shape.type,
            pageId: located.page.id,
            html,
            css,
            fontFaces,
        };
    }

    /**
     * Lists the files of the open file's project (`list_project_files`).
     */
    public static listProjectFiles(): Promise<JsonObject> {
        return ProjectFileReader.fromGlobal().list();
    }

    /**
     * Reads an outline of a file of the project without opening or changing it
     * (`read_project_file`).
     *
     * @param params - `fileId`, optional `pageId`, `nodeId` and `depth`
     */
    public static readProjectFile(params: ReadFileOptions): Promise<JsonObject> {
        return ProjectFileReader.fromGlobal().read(params);
    }
}
