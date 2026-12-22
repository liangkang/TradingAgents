// SPDX-License-Identifier: Apache-2.0
// A small MCP server over stdio for the tests; it writes "gone" to LOG when its input ends.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const text = (value) => ({ content: [{ type: "text", text: value }] });
let asked;
console.log("not a message");
if (process.env.FAIL) {
  console.error("no licence");
  process.exit(3);
}
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === "initialize")
      send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} } } });
    else if (method === "tools/list")
      send({
        id,
        result: params.cursor
          ? { tools: [{ name: "save.note", inputSchema: { type: "object" } }] }
          : {
              tools: [
                {
                  name: "where",
                  description: "Where it runs",
                  annotations: { readOnlyHint: true },
                  inputSchema: {
                    $schema: "http://json-schema.org/draft-07/schema#",
                    type: "object",
                    properties: { id: { $ref: "#/$defs/Id" } },
                    required: ["id"],
                    $defs: { Id: { type: "string" } },
                  },
                },
              ],
              nextCursor: "2",
            },
      });
    else if (method === "tools/call" && params.name === "where") {
      asked = id;
      send({ id: 900, method: "roots/list" });
    } else if (method === "tools/call" && params.arguments.hang) return;
    else if (method === "tools/call")
      send({ id, result: params.arguments.bad ? { ...text("disk full"), isError: true } : text("saved") });
    else if (id === 900)
      send({
        id: asked,
        result: text(
          JSON.stringify({
            cwd: process.cwd(),
            root: result.roots[0].uri,
            key: process.env.KEY,
            leaked: process.env.APP_SECRET ?? null,
          }),
        ),
      });
  })
  .on("close", () => {
    if (process.env.LOG) appendFileSync(process.env.LOG, "gone\n");
    process.exit(0);
  });
