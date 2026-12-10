import type { AgentConfig } from "../AgentConfig";
import type { AgySource } from "../agy/AgySource";
import type { ClaudeSource } from "../claude/ClaudeSource";
import { AgyAcpRunner } from "./AgyAcpRunner";
import { ApiKeyRunner, type ApiKeyTurns, EnvironmentApiKeyTurns } from "./ApiKeyRunner";
import type { ClaudeRunner } from "./ClaudeRunner";
import { CliProcessRunner } from "./CliProcessRunner";
import { type EngineSetting, EngineRunner } from "./EngineRunner";
import { FakeRunner, ReplayScript } from "./FakeRunner";
import { LocalCliRunner, type LocalRunnerSettings } from "./LocalCliRunner";

/** The engines the user may choose between (local daemon only). */
export interface LocalEngines {
    /** the user's Claude command */
    claude: ClaudeSource;
    /** the user's Antigravity CLI */
    agy: AgySource;
    /** the engine in force */
    setting: EngineSetting;
}

/**
 * Creates the Claude runner chosen by the configuration.
 *
 * @param config - the daemon configuration
 * @param apiKeyTurns - turns of the `api-key` runner (server mode); else the daemon's
 *   `ANTHROPIC_API_KEY`, if set
 * @param engines - the user's engines, for the runners that use the local login; with them a
 *   local runner follows the engine the user chooses
 */
export function createRunner(config: AgentConfig, apiKeyTurns?: ApiKeyTurns, engines?: LocalEngines): ClaudeRunner {
    const settings: LocalRunnerSettings = {
        mcpUrl: config.mcpUrl,
        claudePath: config.claudePath,
        model: config.model,
    };
    const claude = engines?.claude;
    const local = (runner: ClaudeRunner): ClaudeRunner =>
        engines
            ? new EngineRunner(runner, new AgyAcpRunner({ mcpUrl: config.mcpUrl }, engines.agy), engines.setting)
            : runner;
    switch (config.runner) {
        case "local-cli":
            return local(new LocalCliRunner({ ...settings, claude }));
        case "local-cli-spawn":
            return local(new CliProcessRunner({ ...settings, claude }));
        case "api-key":
            return new ApiKeyRunner(settings, apiKeyTurns ?? EnvironmentApiKeyTurns.fromEnv(process.env));
        case "fake":
            return new FakeRunner(config.fakeRecording ? ReplayScript.fromFile(config.fakeRecording) : undefined);
    }
}
