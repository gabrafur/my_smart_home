import {readFileSync} from "node:fs";

const tools = JSON.parse(readFileSync(new URL("./descriptors.json", import.meta.url), "utf8"));
const byName = new Map(tools.map(tool => [tool.name, tool]));
const failure = (id, code, message) => ({jsonrpc:"2.0", id, error:{code, message}});

// Install only behind the authenticated frontend. The broker must independently
// check policy and the request-bound confirmation, including on replay.
export function withBacklog(prior, {allowed, confirm, broker}) {
  if (![prior, allowed, confirm, broker].every(fn => typeof fn === "function"))
    throw new TypeError("missing_backlog_gate");
  return async function route(request) {
    if (request?.method === "tools/list") {
      const reply = await prior(request);
      if (!Array.isArray(reply?.result?.tools) || reply.result.nextCursor) return reply;
      const list = [...reply.result.tools];
      for (const tool of tools) {
        if (list.some(t => t.name === tool.name)) return failure(request.id, -32603, "descriptor_conflict");
        if (await allowed(tool.name) === true) list.push(structuredClone(tool));
      }
      return {...reply, result:{...reply.result, tools:list}};
    }
    const name = request?.params?.name;
    if (request?.method !== "tools/call" || !byName.has(name)) return prior(request);
    const {id, params} = request;
    if (request.jsonrpc !== "2.0" || !(Number.isSafeInteger(id) || typeof id === "string")
        || Object.keys(params).some(k => !["name","arguments","_meta"].includes(k))
        || !params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)
        || Buffer.byteLength(JSON.stringify(params.arguments)) > 8192)
      return failure(id ?? null, -32602, "invalid_request");
    const input = structuredClone({name, arguments:params.arguments});
    try {
      if (await allowed(name) !== true) return failure(id, -32601, "not_available");
      if (byName.get(name).annotations.destructiveHint && await confirm(structuredClone(input)) !== true)
        return failure(id, -32600, "confirmation_required");
      const result = await broker(input);
      if (!Array.isArray(result?.content) || typeof result.isError !== "boolean")
        throw new Error("invalid_receipt");
      return {jsonrpc:"2.0", id, result};
    } catch {
      return failure(id, -32603, "unconfirmed_reconcile_same_id");
    }
  };
}
