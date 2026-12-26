import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, test } from "node:test";
import { McpToolsClient } from "./McpToolsClient";

describe("time limit of a workflow's tool call", () => {
    let server: Server | undefined;

    afterEach(() => {
        server?.closeAllConnections();
        server?.close();
    });

    /** An MCP endpoint that answers everything but tool calls. */
    async function silentEndpoint(): Promise<string> {
        server = createServer((request, response) => {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
                const message = body ? JSON.parse(body) : {};
                if (message.method === "tools/call") {
                    return;
                }
                if (message.method !== "initialize") {
                    response.writeHead(message.id === undefined ? 202 : 404).end();
                    return;
                }
                response.writeHead(200, { "content-type": "application/json" }).end(
                    JSON.stringify({
                        jsonrpc: "2.0",
                        id: message.id,
                        result: {
                            protocolVersion: message.params.protocolVersion,
                            capabilities: { tools: {} },
                            serverInfo: { name: "silent", version: "1" },
                        },
                    })
                );
            });
        });
        await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    }

    test("is longer than the plugin bridge's limit", () => {
        assert.equal(McpToolsClient.callTimeoutMs({}), 135_000);
        assert.equal(McpToolsClient.callTimeoutMs({ PENPOT_MCP_TOOL_TIMEOUT_S: "300" }), 315_000);
        assert.equal(McpToolsClient.callTimeoutMs({ PENPOT_MCP_TOOL_TIMEOUT_S: "x" }), 135_000);
    });

    test("applies to the call", async () => {
        const client = new McpToolsClient(await silentEndpoint(), undefined, 300);
        await assert.rejects(client.call("capture_node_screenshot", {}), /timed out/i);
        await client.close();
    });
});
