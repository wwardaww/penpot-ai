import type { RunnerInput } from "../runner/ClaudeRunner";
import type { AcpObject } from "./AcpConnection";

/**
 * Converter of a runner input into the content blocks of an ACP `session/prompt`.
 */
export class AcpPromptContent {
    private static readonly INSTRUCTIONS_TITLE = "Instructions for this session (they hold like a system prompt):";

    /**
     * Content blocks: the instructions when the agent takes no system prompt, the text, the images,
     * then the documents as embedded resources.
     *
     * @param input - the user's input
     * @param instructions - system prompt text to send in the prompt itself, if any
     */
    public static blocks(input: RunnerInput, instructions?: string): AcpObject[] {
        const blocks: AcpObject[] = [];
        if (instructions) {
            blocks.push({ type: "text", text: `${AcpPromptContent.INSTRUCTIONS_TITLE}\n\n${instructions}` });
        }
        blocks.push({ type: "text", text: input.text });
        for (const image of input.images ?? []) {
            blocks.push({ type: "image", mimeType: image.mime, data: image.base64 });
        }
        (input.documents ?? []).forEach((document, index) => {
            const name = encodeURIComponent(document.title ?? `document-${index + 1}.pdf`);
            blocks.push({
                type: "resource",
                resource: { uri: `attachment:///${name}`, mimeType: document.mime, blob: document.base64 },
            });
        });
        return blocks;
    }
}
