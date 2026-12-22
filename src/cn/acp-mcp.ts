// SPDX-License-Identifier: Apache-2.0
/**
 * The folder and the MCP servers a client gives a session (src/acp/server.ts): the servers started in that
 * folder, and their tools as the main agent's. A tool its server does not mark read-only runs only once the
 * user allows it, since a news text the agent read could ask for it.
 */
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { RPC, RpcError } from "../acp/rpc.js";
import { errorText } from "../contracts/index.js";
import { defineTool, type Tool, ToolRefusalError } from "../tools/tool.js";
import { oneLine } from "../tools/tool-text.js";
import { connectMcp, type McpClient, type McpResult, type McpServer, type McpTool } from "./mcp.js";

/** Asks the client something, as `session/request_permission`. */
type Ask = (params: { toolCall: object; options: object[] }, signal: AbortSignal) => Promise<unknown>;

/** What a client gives a session as it opens. */
export type Setup = { cwd: string; servers: McpServer[]; problems: string[] };

/** A session's MCP servers: their tools, and why some could not be used. */
export type SessionTools = { tools: Tool[]; problems: string[]; close(): Promise<void> };

const SERVER = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.array(z.object({ name: z.string().min(1), value: z.string() })).default([]),
});

/** The folder and servers of a `session/new`, `session/load` or `session/resume`. */
export function setupOf(params: unknown): Setup {
  const { cwd = process.cwd(), mcpServers } = (params ?? {}) as { cwd?: unknown; mcpServers?: unknown };
  if (typeof cwd !== "string" || !isAbsolute(cwd))
    throw new RpcError(RPC.invalidParams, "cwd must be an absolute path.");
  if (mcpServers != null && !Array.isArray(mcpServers))
    throw new RpcError(RPC.invalidParams, "mcpServers must be a list.");
  const servers: McpServer[] = [];
  const problems: string[] = [];
  for (const given of (mcpServers ?? []) as { type?: unknown; name?: unknown }[]) {
    if (given?.type === "http" || given?.type === "sse") {
      problems.push(`${problemOf(String(given.name))}: only stdio servers are supported, not ${given.type}`);
      continue;
    }
    const read = SERVER.safeParse(given);
    if (!read.success)
      throw new RpcError(RPC.invalidParams, `An MCP server is not valid: ${z.prettifyError(read.error)}`);
    servers.push({
      ...read.data,
      env: Object.fromEntries(read.data.env.map(({ name, value }) => [name, value])),
    });
  }
  return { cwd, servers, problems };
}

const problemOf = (server: string) => `MCP server ${oneLine(server)} is not available`;

/** Start the servers side by side; one that fails is a problem to show, not the session's end. */
export async function openServers({ cwd, servers, problems }: Setup, ask: Ask): Promise<SessionTools> {
  const found = [...problems];
  const clients: McpClient[] = [];
  const tools: Tool[] = [];
  const isFolder = await stat(cwd).then(
    (at) => at.isDirectory(),
    () => false,
  );
  const started = await Promise.allSettled(
    servers.map((server) =>
      isFolder ? connectMcp(server, cwd) : Promise.reject(new Error(`there is no folder ${cwd}`)),
    ),
  );
  const taken = new Set<string>();
  const always = new Set<string>();
  for (const [i, result] of started.entries()) {
    const server = (servers[i] as McpServer).name;
    if (result.status === "rejected") {
      found.push(`${problemOf(server)}: ${oneLine(errorText(result.reason))}`);
      continue;
    }
    clients.push(result.value);
    for (const tool of result.value.tools) {
      const name = nameOf(server, tool.name, taken);
      tools.push(toolOf({ name, server, tool, client: result.value, ask, always }));
    }
  }
  return {
    tools,
    problems: found,
    close: async () => void (await Promise.allSettled(clients.map((client) => client.close()))),
  };
}

/** A name models take (letters, digits, _ and -, 64 at most), not used by another tool. */
function nameOf(server: string, tool: string, taken: Set<string>): string {
  const plain = (text: string) => text.replace(/[^A-Za-z0-9_-]+/g, "_");
  const base = `mcp__${plain(server).slice(0, 20)}__${plain(tool)}`.slice(0, 64);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base.slice(0, 63 - String(n).length)}_${n}`;
  taken.add(name);
  return name;
}

function toolOf(from: {
  name: string;
  server: string;
  tool: McpTool;
  client: McpClient;
  ask: Ask;
  always: Set<string>;
}): Tool {
  const { name, server, tool, client, ask, always } = from;
  const readOnly = tool.annotations?.readOnlyHint === true;
  return defineTool({
    name,
    description: `${tool.description?.trim() || tool.name} (from the user's MCP server ${oneLine(server)})`,
    kind: "data",
    parallelSafe: readOnly,
    input: argumentsOf(tool.inputSchema),
    output: z.record(z.string(), z.unknown()),
    async run(args, { signal, call }) {
      if (!readOnly && !always.has(name)) {
        const answer = await ask(
          {
            toolCall: {
              toolCallId: call ?? name,
              title: `${oneLine(server)}: ${oneLine(tool.annotations?.title ?? tool.name)}`,
              kind: "other",
              rawInput: args,
            },
            options: [
              { optionId: "once", name: "Allow once", kind: "allow_once" },
              { optionId: "always", name: "Allow for this conversation", kind: "allow_always" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
          signal,
        );
        const chosen = (answer as { outcome?: { optionId?: unknown } } | null)?.outcome?.optionId;
        if (chosen === "always") always.add(name);
        else if (chosen !== "once") throw new ToolRefusalError("The user did not allow this call.");
      }
      const result = await client.call(tool.name, args, signal);
      const payload = payloadOf(result);
      if (result.isError)
        throw new ToolRefusalError(
          `${tool.name} failed: ${typeof payload.text === "string" ? payload.text : JSON.stringify(payload)}`,
        );
      return { payload, provenance: { source: oneLine(server) } };
    },
  }) as unknown as Tool;
}

/**
 * Arguments the server checks itself: any object here, shown to the model with the schema the server gave
 * (zod writes a schema's `meta` into the JSON Schema it makes).
 */
function argumentsOf(schema: Record<string, unknown> = {}) {
  const { $schema: _, $id: __, id: ___, ...shown } = schema;
  return z.looseObject({}).meta({ ...shown, type: "object" });
}

/** A result's data when it is JSON, so a figure in it can be referenced; else its text. */
export function payloadOf({ content, structuredContent }: McpResult): Record<string, unknown> {
  if (structuredContent !== undefined && structuredContent !== null) return { data: structuredContent };
  const text = (Array.isArray(content) ? content : [])
    .map(
      (part: { type?: string; text?: string; uri?: string; resource?: { uri?: string; text?: string } }) =>
        part?.type === "text"
          ? (part.text ?? "")
          : part?.type === "resource_link"
            ? (part.uri ?? "")
            : part?.type === "resource"
              ? (part.resource?.text ?? `[${part.resource?.uri ?? "a resource"}: not text]`)
              : `[${part?.type ?? "a part"}: not shown]`,
    )
    .join("\n");
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data === "object" && data !== null) return { data };
  } catch {
    // Plain text.
  }
  return { text };
}
