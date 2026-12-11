import { test } from "node:test";
import assert from "node:assert/strict";
import { chatAccumulator, toChatMessages, toChatTools } from "./chat-completions.js";
import { completeResponse } from "./inference.js";

test("histórico Responses vira mensagens Chat", () => {
  const messages = toChatMessages("sys", [
    { role: "user", content: "oi" },
    { type: "reasoning", summary: [] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "vou ver" }] },
    { type: "function_call", call_id: "a", name: "bash", arguments: "{}" },
    { type: "function_call", call_id: "b", name: "http", arguments: "{\"u\":1}" },
    { type: "function_call_output", call_id: "a", output: "ok" },
    { type: "function_call_output", call_id: "b", output: "ok2" },
  ]);
  assert.deepEqual(messages, [
    { role: "system", content: "sys" },
    { role: "user", content: "oi" },
    {
      role: "assistant",
      content: "vou ver",
      tool_calls: [
        { id: "a", type: "function", function: { name: "bash", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "http", arguments: "{\"u\":1}" } },
      ],
    },
    { role: "tool", tool_call_id: "a", content: "ok" },
    { role: "tool", tool_call_id: "b", content: "ok2" },
  ]);
  assert.deepEqual(
    toChatTools([{ type: "function", name: "bash", description: "B", parameters: { type: "object" }, strict: false }]),
    [{ type: "function", function: { name: "bash", description: "B", parameters: { type: "object" } } }],
  );
});

test("chunks Chat são acumulados em saída Responses", () => {
  const acc = chatAccumulator();
  acc.push({ choices: [{ delta: { content: "Ol" } }] });
  acc.push({ choices: [{ delta: { content: "á" } }] });
  acc.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "bash", arguments: "{\"cmd\"" } }] } }] });
  acc.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] } }] });
  // Servers that reuse index 0 for each complete call
  acc.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c2", function: { name: "http", arguments: "{}" } }] }, finish_reason: "tool_calls" }] });
  acc.push({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  const r = acc.result();
  assert.equal(r.output_text, "Olá");
  assert.deepEqual(r.usage, { input_tokens: 5, output_tokens: 2 });
  assert.deepEqual(
    r.output.slice(1).map((o: any) => [o.call_id, o.name, o.arguments]),
    [["c1", "bash", "{\"cmd\":1}"], ["c2", "http", "{}"]],
  );
});

test("modo compatível usa URL base e /chat/completions sem exigir chave", async () => {
  let url = "", auth = "";
  const sse = [
    { choices: [{ delta: { content: "ok" } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ].map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n";
  const response = await completeResponse(
    {
      project: { authMode: "compatible", model: "local", compatibleBaseUrl: "http://localhost:9999/v1/" },
      input: [{ role: "user", content: "oi" }],
      signal: new AbortController().signal,
    },
    {
      fetch: async (u, init) => {
        url = String(u);
        auth = new Headers(init!.headers as any).get("authorization") || "";
        return new Response(sse, { headers: { "content-type": "text/event-stream" } });
      },
    },
  );
  assert.equal(url, "http://localhost:9999/v1/chat/completions");
  assert.match(auth, /Bearer/);
  assert.equal(response.output_text, "ok");
});

test("modo compatível sem URL base falha com orientação", async () => {
  const old = process.env.OPENAI_COMPATIBLE_BASE_URL;
  delete process.env.OPENAI_COMPATIBLE_BASE_URL;
  await assert.rejects(
    completeResponse({ project: { authMode: "compatible", model: "m" }, input: [], signal: new AbortController().signal }),
    /URL base/,
  );
  if (old) process.env.OPENAI_COMPATIBLE_BASE_URL = old;
});

test("estouro de contexto de servidor local vira context_length_exceeded", async () => {
  for (const message of [
    "the request exceeds the available context size, try increasing it",
    "This model's maximum context length is 8192 tokens.",
  ]) {
    await assert.rejects(
      completeResponse(
        {
          project: { authMode: "compatible", model: "m", compatibleBaseUrl: "http://localhost:9999/v1" },
          input: [{ role: "user", content: "oi" }],
          signal: new AbortController().signal,
        },
        {
          fetch: async () =>
            new Response(JSON.stringify({ error: { message, type: "exceed_context_size_error" } }), {
              status: 400,
              headers: { "content-type": "application/json" },
            }),
        },
      ),
      (error: any) => error.code === "context_length_exceeded" && /janela de contexto/.test(error.message),
    );
  }
});
