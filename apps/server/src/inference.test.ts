import { test } from "node:test";
import assert from "node:assert/strict";
import { completeResponse, listChatGPTModels } from "./inference.js";

const tools = [
  {
    type: "function" as const,
    name: "bash",
    description: "Bash",
    parameters: { type: "object" },
    strict: false,
  },
];
const signal = new AbortController().signal;
test("esforço é enviado nos dois modos e padrão omite reasoning", async () => {
  for (const authMode of ["api_key", "chatgpt", "openrouter"]) {
    for (const effort of [
      undefined,
      "auto",
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ] as const) {
      let body: any;
      await completeResponse(
        {
          project: {
            authMode,
            model: "selected-model",
            apiKey: "test",
            openrouterApiKey: "router-test",
            reasoningEffort: effort,
          },
          input: [],
          signal,
        },
        {
          getAccessToken: async () => "test",
          fetch: async (_url, init) => {
            body = JSON.parse(init!.body as string);
            return mockStream([
              {
                type: "response.completed",
                response: { status: "completed", output: [] },
              },
            ]);
          },
        },
      );
      assert.equal(body.model, "selected-model");
      assert.deepEqual(
        body.reasoning,
        effort && effort !== "auto" ? { effort } : undefined,
      );
    }
  }
});
test("nível incompatível informa ajuste sem repetir solicitação", async () => {
  let calls = 0;
  await assert.rejects(
    completeResponse(
      {
        project: {
          model: "selected-model",
          apiKey: "test",
          reasoningEffort: "high",
        },
        input: [],
        signal,
      },
      {
        fetch: async () => {
          calls++;
          return new Response(
            JSON.stringify({
              error: {
                message: "Unsupported reasoning effort",
                param: "reasoning.effort",
                code: "unsupported_value",
              },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        },
      },
    ),
    /esforço de raciocínio/,
  );
  assert.equal(calls, 1);
});
function mockStream(events: unknown[]) {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("OpenRouter usa endpoint e chave próprios e preserva ferramentas e continuidade", async () => {
  const input: any[] = [{ role: "user", content: "teste" }];
  let text = "";
  for (let turn = 0; turn < 2; turn++) {
    const response = await completeResponse(
      {
        project: {
          authMode: "openrouter",
          model: "provider/model",
          apiKey: "wrong-key",
          openrouterApiKey: "router-secret",
        },
        input,
        tools,
        instructions: "Investigue",
        signal,
        onDelta: (delta) => {
          text += delta;
        },
      },
      {
        getAccessToken: async () => {
          throw new Error("OAuth não deve ser consultado");
        },
        fetch: async (url, init) => {
          assert.equal(String(url), "https://openrouter.ai/api/v1/responses");
          assert.equal(
            new Headers(init?.headers).get("authorization"),
            "Bearer router-secret",
          );
          const body = JSON.parse(init!.body as string);
          assert.equal(body.model, "provider/model");
          assert.equal(body.instructions, "Investigue");
          assert.deepEqual(body.tools, tools);
          assert.deepEqual(body.input, input);
          assert.equal(body.stream, true);
          assert.equal(body.store, false);
          return mockStream([
            { type: "response.output_text.delta", delta: "ok" },
            {
              type: "response.completed",
              response: {
                status: "completed",
                output:
                  turn === 0
                    ? [
                        {
                          type: "function_call",
                          name: "bash",
                          call_id: "c1",
                          arguments: "{}",
                        },
                      ]
                    : [],
              },
            },
          ]);
        },
      },
    );
    input.push(...response.output);
    if (turn === 0)
      input.push({
        type: "function_call_output",
        call_id: "c1",
        output: "resultado",
      });
  }
  assert.equal(text, "okok");
});

test("provedor fixo é exclusivo da OpenRouter e independente do reasoning", async () => {
  for (const authMode of ["openrouter", "api_key", "chatgpt"]) {
    for (const openrouterProvider of [undefined, "", "  ", " relace/fp4 "]) {
      await completeResponse(
        {
          project: {
            authMode,
            model: "chosen",
            apiKey: "test",
            openrouterApiKey: "router",
            openrouterProvider,
            reasoningEffort: "high",
          },
          input: [],
          signal,
        },
        {
          getAccessToken: async () => "token",
          fetch: async (_url, init) => {
            const body = JSON.parse(init!.body as string);
            assert.deepEqual(
              body.provider,
              authMode === "openrouter" && openrouterProvider?.trim()
                ? { only: ["relace/fp4"], allow_fallbacks: false }
                : undefined,
            );
            assert.deepEqual(body.reasoning, { effort: "high" });
            return mockStream([
              {
                type: "response.completed",
                response: { status: "completed", output: [] },
              },
            ]);
          },
        },
      );
    }
  }
});

test("OpenRouter oculta chave em erros sem repetir ou trocar provedor", async () => {
  let calls = 0;
  await assert.rejects(
    completeResponse(
      {
        project: {
          authMode: "openrouter",
          model: "provider/model",
          openrouterApiKey: "router-secret",
          apiKey: "wrong",
        },
        input: [],
        signal,
      },
      {
        fetch: async () => {
          calls++;
          return Response.json(
            { error: { message: "router-secret", code: "invalid_api_key" } },
            { status: 401 },
          );
        },
      },
    ),
    (error: any) =>
      /OpenRouter/.test(error.message) &&
      !/router-secret|ChatGPT/.test(error.message),
  );
  assert.equal(calls, 1);
});

test("chat preserva diagnóstico HTTP e streaming sem truncar a mensagem", async () => {
  const detail = "Detalhe original ".repeat(200);
  for (const fetch of [
    async () =>
      Response.json(
        { error: { message: detail, code: "server_error" } },
        { status: 500 },
      ),
    async () =>
      mockStream([
        {
          type: "response.failed",
          response: { error: { code: "server_error", message: detail } },
        },
      ]),
    async () =>
      mockStream([{ type: "error", code: "server_error", message: detail }]),
  ]) {
    await assert.rejects(
      completeResponse(
        { project: { model: "x", apiKey: "secret" }, input: [], signal },
        { fetch },
      ),
      (error) =>
        error instanceof Error &&
        error.message.includes("( ".trim()) &&
        error.message.includes("server_error") &&
        error.message.includes(detail),
    );
  }
});
test("API key e ChatGPT preservam modelo, streaming e ferramentas; token é consultado a cada chamada", async () => {
  let tokens = 0;
  const requests: any[] = [];
  let text = "";
  const deps = {
    getAccessToken: async () => {
      tokens++;
      return "private-token";
    },
    fetch: async (_url: any, init: any) => {
      requests.push({
        body: JSON.parse(init.body),
        authorization: new Headers(init.headers).get("authorization"),
      });
      return mockStream([
        { type: "response.output_text.delta", delta: "Olá" },
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "function_call",
                name: "bash",
                namespace: "deepcheck",
                call_id: "c1",
                arguments: "{}",
              },
            ],
          },
        },
      ]);
    },
  };
  for (const authMode of ["apiKey", "chatgpt", "chatgpt"]) {
    const response = await completeResponse(
      {
        project: { authMode, model: "chosen-model", apiKey: "api-key" },
        input: [{ role: "user", content: "teste" }],
        tools,
        signal,
        onDelta: (delta) => (text += delta),
      },
      deps,
    );
    assert.equal((response.output[0] as any).name, "bash");
    assert.equal((response.output[0] as any).namespace, "deepcheck");
  }
  assert.equal(tokens, 2);
  assert.equal(text, "OláOláOlá");
  assert.equal(requests[0].body.tools[0].type, "function");
  assert.equal(requests[1].body.tools[0].type, "namespace");
  assert.equal(requests[1].body.tools[0].tools[0].name, "bash");
  for (const { body } of requests) {
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.model, "chosen-model");
    assert.ok(Array.isArray(body.input));
    assert.equal(body.previous_response_id, undefined);
  }
});
test("falhas não repetem chamadas nem expõem token", async () => {
  let calls = 0;
  await assert.rejects(
    completeResponse(
      { project: { model: "x", apiKey: "secret" }, input: [], signal },
      {
        fetch: async () => {
          calls++;
          return new Response(
            JSON.stringify({
              error: { message: "secret", code: "invalid_api_key" },
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        },
      },
    ),
    (error) =>
      error instanceof Error &&
      !error.message.includes("secret") &&
      /Credencial/.test(error.message),
  );
  assert.equal(calls, 1);
  for (const type of ["response.failed", "response.incomplete", "error"])
    await assert.rejects(
      completeResponse(
        { project: { model: "x", apiKey: "secret" }, input: [], signal },
        {
          fetch: async () =>
            mockStream([
              {
                type,
                response: { error: { code: "context_length_exceeded" } },
                code: "bad_request",
              },
            ]),
        },
      ),
    );
  await assert.rejects(
    completeResponse(
      { project: { model: "x", apiKey: "secret" }, input: [], signal },
      { fetch: async () => mockStream([]) },
    ),
    /sem uma resposta completa/,
  );
});
test("catálogo usa slug e display_name apenas dos modelos visíveis", async () => {
  const result = await listChatGPTModels(signal, {
    getAccessToken: async () => "token",
    fetch: async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/models");
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer token",
      );
      return Response.json({
        models: [
          { slug: "selected", display_name: "Escolhido", visibility: "list" },
          { slug: "hidden", visibility: "hide" },
        ],
      });
    },
  });
  assert.deepEqual(result, [{ id: "selected", name: "Escolhido" }]);
});
test("cancelamento não despacha e falha de login não usa API key como fallback", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const deps = {
    getAccessToken: async () => {
      throw new Error("Entre novamente com ChatGPT.");
    },
    fetch: async () => {
      calls++;
      return mockStream([]);
    },
  };
  await assert.rejects(
    completeResponse(
      {
        project: {
          authMode: "chatgpt",
          model: "chosen",
          apiKey: "must-not-use",
        },
        input: [],
        signal: controller.signal,
      },
      deps,
    ),
  );
  await assert.rejects(
    completeResponse(
      {
        project: {
          authMode: "chatgpt",
          model: "chosen",
          apiKey: "must-not-use",
        },
        input: [],
        signal,
      },
      deps,
    ),
    /Entre novamente/,
  );
  assert.equal(calls, 0);
});
