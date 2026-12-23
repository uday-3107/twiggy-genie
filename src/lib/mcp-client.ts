import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type McpToolDef = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

export type McpCallResult = {
  ok: boolean;
  isError: boolean;
  data: unknown;
};

export type McpConnection = {
  tools: McpToolDef[];
  call: (name: string, args: unknown) => Promise<McpCallResult>;
  close: () => Promise<void>;
};

function errorResult(): McpCallResult {
  return {
    ok: false,
    isError: true,
    data: {
      error: "mcp_call_failed",
      message: "The service request failed.",
      hint: "Try again or use a different dish.",
    },
  };
}

export async function openMcp(baseUrl: string | URL, token: string): Promise<McpConnection> {
  const url = new URL("/mcp", baseUrl);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  await client.connect(transport);
  const listed = await client.listTools();
  const tools: McpToolDef[] = listed.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: (tool.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
  }));

  return {
    tools,
    async call(name, args) {
      const safeArgs =
        args && typeof args === "object" && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : {};
      try {
        const result = await client.callTool({ name, arguments: safeArgs });
        const content = Array.isArray(result.content) ? result.content : [];
        const text = content.find(
          (part) => part && typeof part === "object" && "type" in part && part.type === "text",
        ) as { text?: unknown } | undefined;
        let data: unknown;
        if (result.structuredContent !== undefined) {
          data = result.structuredContent;
        } else if (typeof text?.text === "string") {
          try {
            data = JSON.parse(text.text);
          } catch {
            data = { message: text.text };
          }
        } else {
          data = { message: "No result returned." };
        }
        const isError = Boolean(result.isError);
        return { ok: !isError, isError, data };
      } catch (error) {
        console.error(
          "MCP tool call failed:",
          name,
          error instanceof Error ? error.message : "unknown error",
        );
        return errorResult();
      }
    },
    async close() {
      try {
        await client.close();
      } catch {
        // The request is already ending; closing errors do not change the answer.
      }
      try {
        await transport.close();
      } catch {
        // Ignore a duplicate close.
      }
    },
  };
}
