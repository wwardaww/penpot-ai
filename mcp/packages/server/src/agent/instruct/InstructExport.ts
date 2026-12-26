import { mkdir, rm, writeFile } from "fs/promises";
import { dirname, join } from "path";
import type { WorkflowContext, WorkflowWorkspaceApi } from "@penpot/mcp-common";
import { BuildLock } from "../build/BuildLock";
import { GameUiExport } from "../linked/GameUiExport";
import { LinkedFolders } from "../linked/LinkedFolders";
import { LinkedWorkspace } from "../linked/LinkedWorkspace";
import { RedesignScreens, type ScreenBoard } from "../linked/RedesignScreens";
import { FolderPaths } from "../workspace/FolderPaths";
import type { ProjectOutput } from "../workspace/ProjectOutput";
import { DesignSpecExport, type ScreenFiles } from "./DesignSpecExport";
import { GuideWriter, type SpecTarget } from "./GuideWriter";
import { SpecFolder } from "./SpecFolder";

/** Params of the `instruct` workflow. */
export interface InstructParams {
    action?: "plan" | "run";
}

/** Why Instruct cannot run. */
export type InstructErrorCode =
    "no-folder" | "folder-missing" | "folder-refused" | "folder-taken" | "no-screens" | "busy";

/** Refusal of the `instruct` workflow, reported as `result {error, message}`. */
export class InstructError extends Error {
    constructor(
        public readonly code: InstructErrorCode,
        message: string
    ) {
        super(message);
        this.name = "InstructError";
    }
}

/** `result` of a `plan`. */
export interface InstructPlanResult {
    action: "plan";
    /** the `PenforgeUI` folder a run writes */
    folder: string;
    screens: ScreenBoard[];
}

/** `result` of a `run`. */
export interface InstructRunResult {
    action: "run";
    folder: string;
    /** paths relative to the picked folder; `captured` false when a PNG could not be taken */
    screens: Array<{ name: string; slug: string; png1x: string; png2x: string; guide: string; captured: boolean }>;
    assets: number;
    /** files the user had changed since the last run, moved to `PenforgeUI/kept/` */
    kept: string[];
}

/** Navigation of the design, from `get_prototype_graph`. */
interface FlowEdge {
    from: string;
    to: string;
    trigger: string;
    sourceName: string;
}

/**
 * Instruct (W41): writes the design of a project as a specification for a developer, without any
 * code. The result is the `PenforgeUI/` folder in the folder the user picked:
 * `screens/` (PNG 1× and 2×), `assets/`, `tokens.json`, `fonts.md`, `README.md` and one
 * `guides/<screen>.md` per screen.
 *
 * Everything is prepared in the project's own `.penforge/instruct/` first. The guides hold the
 * design data the daemon reads itself and short notes Claude writes without tools
 * ({@link GuideWriter}). The daemon copies the files into the user's folder ({@link SpecFolder})
 * as they are ready: the screens, assets, tokens and data guides first, then the notes after each
 * Claude turn, so the folder fills while the run goes on and a stopped run keeps what was done.
 * Files of the last run are removed only when the run ends. No git command runs.
 *
 * A Game UI project gets guides for its engine's UI system. Unlike its Re-Design
 * ({@link GameUiExport}), Instruct leaves the game's folder and repository alone.
 */
export class InstructExport {
    private static readonly GENERATOR = "penforge-instruct";
    private static readonly STAGING = "instruct";

    private readonly spec: DesignSpecExport;

    constructor(private readonly ctx: WorkflowContext) {
        this.spec = new DesignSpecExport(ctx, 2);
    }

    /** Tells what a run would write. */
    public async plan(): Promise<InstructPlanResult> {
        const folder = this.folder();
        return { action: "plan", folder, screens: await this.boards() };
    }

    /** Writes the specification. */
    public async run(): Promise<InstructRunResult> {
        const folder = this.folder();
        const release = BuildLock.tryAcquire(`${this.ctx.workspace.root}#instruct`);
        if (release === null) {
            throw new InstructError("busy", "Instruct is already running for this project");
        }
        const staging = this.ctx.workspace.resolve(join(this.ctx.workspace.metaDir, InstructExport.STAGING));
        try {
            const boards = await this.boards();
            if (boards.length === 0) {
                throw new InstructError("no-screens", "The file has no screen boards");
            }
            await rm(staging, { recursive: true, force: true });
            return await this.write(folder, staging, boards);
        } finally {
            await rm(staging, { recursive: true, force: true }).catch(() => undefined);
            release();
        }
    }

    private async write(folder: string, staging: string, boards: ScreenBoard[]): Promise<InstructRunResult> {
        const out = join(staging, SpecFolder.NAME);
        for (const dir of ["screens", "assets", "guides"]) {
            await mkdir(join(out, dir), { recursive: true });
        }
        const target = new SpecFolder(folder, this.ctx.workspace.projectId);
        const screens = await this.spec.screens(out, boards);
        this.progress("assets", "Exporting icons and images");
        const facts = await this.spec.facts(boards);
        const assets = await this.spec.assets(out, facts.assets);
        this.progress("tokens", "Writing tokens and fonts");
        const themes = await this.spec.tokens(out, facts, InstructExport.GENERATOR);
        await writeFile(
            join(out, "fonts.md"),
            DesignSpecExport.fontsMarkdown(
                facts,
                this.target === "game"
                    ? GameUiExport.FONTS_TEXT
                    : {
                          intro: ["Families, sizes and weights used by the screens."],
                          sizes: this.target === "mobile" ? "Sizes (pt / dp)" : "Sizes (px)",
                      }
            ),
            "utf8"
        );
        this.checkCancelled();
        // the screens are in the folder before Claude starts on the guides
        await target.publish(out, true);
        const edges = await this.flows();
        const uiSystem = await this.uiSystem();
        await this.writeGuides(boards, out, screens, edges, uiSystem, () => target.publish(out, true));
        await writeFile(join(out, "README.md"), this.readme(boards, screens, assets, edges, themes, uiSystem), "utf8");
        this.checkCancelled();
        this.progress("write", "Writing the folder");
        const published = await target.publish(out);
        return {
            action: "run",
            folder,
            screens: screens.map((screen) => ({
                name: screen.name,
                slug: screen.slug,
                png1x: `${SpecFolder.NAME}/${screen.png1x}`,
                png2x: `${SpecFolder.NAME}/${screen.png2x}`,
                guide: `${SpecFolder.NAME}/guides/${screen.slug}.md`,
                captured: screen.captured,
            })),
            assets,
            kept: published.kept,
        };
    }

    /** The `PenforgeUI` folder to write, checked again before every run. */
    private folder(): string {
        const workspace = this.ctx.workspace as WorkflowWorkspaceApi & { outputFolder?: ProjectOutput | null };
        const root = workspace.outputFolder?.outputRoot;
        if (!root) {
            throw new InstructError("no-folder", "Pick an output folder first");
        }
        if (!new FolderPaths().isRealFolder(root)) {
            throw new InstructError("folder-missing", "The output folder does not exist any more");
        }
        // <home>/projects/<id>
        if (new LinkedFolders(dirname(dirname(workspace.root))).isRefusedRoot(root)) {
            throw new InstructError("folder-refused", "This folder cannot be used");
        }
        const folder = join(root, SpecFolder.NAME);
        if (!SpecFolder.isFreeOrOwn(folder, workspace.projectId)) {
            throw new InstructError("folder-taken", "The PenforgeUI folder there was not written by this project");
        }
        return folder;
    }

    private async boards(): Promise<ScreenBoard[]> {
        return new RedesignScreens(this.ctx).list();
    }

    private get target(): SpecTarget {
        const { projectType, platform } = this.ctx.context;
        return projectType === "game" ? "game" : platform === "mobile" ? "mobile" : "web";
    }

    /** Name of the UI system a Game UI project's guides are for; null for other projects. */
    private async uiSystem(): Promise<string | null> {
        if (this.target !== "game") {
            return null;
        }
        const engine = LinkedWorkspace.of(this.ctx).link?.engine ?? null;
        return GameUiExport.frameworkName(await GameUiExport.framework(this.ctx, engine));
    }

    private async flows(): Promise<FlowEdge[]> {
        const graph = await this.read("get_prototype_graph", {});
        const edges = (graph as { edges?: unknown } | null)?.edges;
        return (Array.isArray(edges) ? edges : [])
            .filter((edge) => edge !== null && typeof edge === "object")
            .map((edge: Record<string, unknown>) => ({
                from: String(edge.from ?? ""),
                to: String(edge.to ?? ""),
                trigger: String(edge.trigger ?? ""),
                sourceName: String(edge.sourceName ?? ""),
            }));
    }

    private async read(tool: string, args: Record<string, unknown>): Promise<unknown> {
        try {
            const result = await this.ctx.tools.call(tool, args);
            return result.isError ? null : JSON.parse(result.text);
        } catch {
            return null;
        }
    }

    private async writeGuides(
        boards: ScreenBoard[],
        out: string,
        screens: ScreenFiles[],
        edges: FlowEdge[],
        uiSystem: string | null,
        publish: () => Promise<unknown>
    ): Promise<void> {
        const animations = await this.read("get_animation_spec", { fileId: this.ctx.context.fileId });
        const names = new Map(boards.map((board) => [board.boardId, board.name]));
        const named = edges.map((edge) => ({
            ...edge,
            fromName: names.get(edge.from) ?? null,
            toName: names.get(edge.to) ?? null,
        }));
        await new GuideWriter(this.ctx, this.target, uiSystem).write(
            join(out, "guides"),
            screens,
            boards,
            named,
            animations,
            publish
        );
    }

    private readme(
        boards: ScreenBoard[],
        screens: ScreenFiles[],
        assets: number,
        edges: FlowEdge[],
        themes: { themes: string[]; active: string[] },
        uiSystem: string | null
    ): string {
        const subject = { web: "a responsive web app", mobile: "a mobile app", game: "an in-game UI" }[this.target];
        const guides = {
            web: "layout tree, sizes and breakpoints, states, flows, animations",
            mobile: "layout tree, sizes and safe areas, states, flows, animations",
            game: "layout tree, anchors and sizes, states, flows, animations, engine steps",
        }[this.target];
        const slugs = new Map(boards.map((board, index) => [board.boardId, screens[index]]));
        const links = edges
            .filter((edge) => slugs.has(edge.from) && slugs.has(edge.to))
            .map(
                (edge) =>
                    `- [${slugs.get(edge.from)!.name}](guides/${slugs.get(edge.from)!.slug}.md) — ` +
                    `${edge.sourceName || "screen"} (${edge.trigger || "click"}) → ` +
                    `[${slugs.get(edge.to)!.name}](guides/${slugs.get(edge.to)!.slug}.md)`
            );
        return [
            "# PenforgeUI",
            "",
            `Specification of ${subject}, exported from Penpot by`,
            uiSystem === null
                ? "Penforge. It holds no code: build the app from the screens, tokens and guides with any stack."
                : `Penforge. It holds no code: build the screens in ${uiSystem} from the images, tokens and guides.`,
            "",
            "## Folder",
            "- `screens/` — every screen as PNG at 1× and 2× (`<screen>@2x.png`).",
            `- \`assets/\` — ${assets} icons and images (PNG at 2×, SVG for vector icons).`,
            "- `tokens.json` — colours, type scale, spacing, radii and the design tokens (DTCG).",
            ...(themes.themes.length > 1
                ? [
                      `- Themes: ${themes.themes.join(", ")}. \`tokens.json\` → \`themes\` holds the tokens of each; the` +
                          ` screens show ${themes.active.length > 0 ? themes.active.join(", ") : "the active sets"}.` +
                          " Build every theme from its tokens and let the user switch between them.",
                  ]
                : []),
            "- `fonts.md` — font families, sizes and where to get them.",
            `- \`guides/\` — one guide per screen: ${guides}.`,
            "",
            "## Screens",
            ...screens.map((screen) => `- [${screen.name}](guides/${screen.slug}.md) — ![](${screen.png1x})`),
            ...(links.length > 0 ? ["", "## Flows between screens", ...links] : []),
            "",
            "Run Instruct again after design changes: the files listed in `.penforge-ui.json` are replaced. Files",
            "you add stay; files you changed are moved to `kept/` first.",
            "",
        ].join("\n");
    }

    private progress(step: "assets" | "tokens" | "write", text: string): void {
        this.ctx.emit("progress", { step, text });
    }

    private checkCancelled(): void {
        if (this.ctx.signal.aborted) {
            throw new Error("cancelled");
        }
    }
}
