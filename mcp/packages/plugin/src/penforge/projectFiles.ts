import type { JsonObject } from "./serialize.ts";

/** Options of {@link ProjectFileReader.read}. */
export interface ReadFileOptions {
    fileId: string;
    pageId?: string;
    nodeId?: string;
    depth?: number;
}

/**
 * Reader of the other Penpot files of the open file's project, through the management API
 * (`penpotMgmt`). It only lists and reads: nothing here can open, rename or change a file.
 */
export class ProjectFileReader {
    private readonly mgmt: any;

    /**
     * @param mgmt - the management API (`penpotMgmt`)
     */
    constructor(mgmt: any) {
        this.mgmt = mgmt;
    }

    /**
     * Lists the files of the project the open file belongs to, the open one marked with `open`.
     */
    public async list(): Promise<JsonObject> {
        const openId = this.openFileId();
        const open = await this.mgmt.getFile(openId);
        const projects: any[] = await this.mgmt.listProjects({ teamId: open.teamId });
        const project = projects.find((candidate) => candidate.id === open.projectId);
        if (!project) {
            throw new Error("The project of the open file was not found.");
        }
        const files: any[] = await project.listFiles();
        return {
            projectId: project.id,
            projectName: project.name,
            openFileId: openId,
            files: files.map((file) => ({
                id: file.id,
                name: file.name,
                modifiedAt: file.modifiedAt,
                ...(file.id === openId ? { open: true } : {}),
            })),
        };
    }

    /**
     * Reads an outline of a file without opening or changing it: the overview without `pageId`,
     * else the layers of that page.
     *
     * @param options - `fileId`, optional `pageId`, `nodeId` and `depth`
     */
    public async read(options: ReadFileOptions): Promise<JsonObject> {
        if (typeof this.mgmt?.penforgeReadFile !== "function") {
            throw new Error(
                "This Penpot build cannot read other files. Rebuild the frontend (scripts/penforge-build) " +
                    "and reload the tab."
            );
        }
        const { fileId, ...rest } = options;
        return await this.mgmt.penforgeReadFile(fileId, rest);
    }

    private openFileId(): string {
        const fileId = this.mgmt?.workspace?.fileId;
        if (typeof fileId !== "string" || fileId.length === 0) {
            throw new Error("No Penpot file is open in this tab.");
        }
        return fileId;
    }

    /** The management API of this plugin, or an error when the plugin has none. */
    public static fromGlobal(): ProjectFileReader {
        const mgmt = typeof penpotMgmt === "undefined" ? null : penpotMgmt;
        if (!mgmt) {
            throw new Error("The Penpot management API is not available to this plugin.");
        }
        return new ProjectFileReader(mgmt);
    }
}
