import type { AgyModelOption } from "@penpot/mcp-common";

/**
 * Models of the Google Antigravity CLI (`agy`) and the models of the turns that run on it.
 *
 * `agy models` names a model `<family>-<level>` (`gemini-4-neon-high`), where the level is how
 * much the model thinks. Workflows ask for Claude aliases (`opus`, `sonnet`, `haiku`); on `agy`
 * they keep the family the user picked and choose the level: `opus` thinks most, `haiku` least.
 */
export class AgyModels {
    /** Family of the aliases when the user left the model to `agy`, which also starts with it. */
    public static readonly DEFAULT_FAMILY = "gemini-4-neon";

    private static readonly ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
    private static readonly LEVEL = /-(low|medium|high|xhigh)$/;
    private static readonly ALIAS_LEVELS: Readonly<Record<string, string>> = {
        opus: "high",
        sonnet: "medium",
        haiku: "low",
    };

    /**
     * Checks a model the user sets.
     *
     * @param value - the text the user typed
     * @returns the model id without surrounding spaces, "" to leave the model to `agy`, or null when
     *   it cannot be a model id
     */
    public static parse(value: string): string | null {
        const model = value.trim();
        return model === "" || AgyModels.ID.test(model) ? model : null;
    }

    /**
     * Whether a model is one of Anthropic's Claude models, which need no drawing guide.
     *
     * @param model - a model id; "" for the default of `agy`, a Gemini model
     */
    public static isClaude(model: string): boolean {
        return /^claude-/i.test(model.trim());
    }

    /**
     * Gets the models to try for a turn, best first.
     *
     * @param configured - the user's model, "" for the default of `agy`
     * @param requested - the model the turn asks for: an alias, an `agy` model id, or another
     *   provider's id that `agy` may not know (the user's model follows it then)
     * @returns model ids; empty when `agy` keeps its own default
     */
    public static candidates(configured: string, requested?: string): string[] {
        const wanted = requested?.trim().toLowerCase();
        const level = wanted ? AgyModels.ALIAS_LEVELS[wanted] : undefined;
        const first = level ? AgyModels.withLevel(configured, level) : requested?.trim();
        return [...new Set([first, configured].filter((model): model is string => !!model))];
    }

    /**
     * Reads the output of `agy models`: one `id<TAB>label` line per model.
     *
     * @param output - what the command printed
     */
    public static parseList(output: string): AgyModelOption[] {
        const models: AgyModelOption[] = [];
        for (const line of output.split(/\r?\n/)) {
            const [id, label] = line.split("\t");
            if (label !== undefined && AgyModels.ID.test(id.trim())) {
                models.push({ id: id.trim(), label: label.trim() || id.trim() });
            }
        }
        return models;
    }

    /** The model of the configured family at a level; a model without levels stays as it is. */
    private static withLevel(configured: string, level: string): string {
        if (configured === "") {
            return `${AgyModels.DEFAULT_FAMILY}-${level}`;
        }
        return AgyModels.LEVEL.test(configured) ? configured.replace(AgyModels.LEVEL, `-${level}`) : configured;
    }
}
