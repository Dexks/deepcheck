import { test } from "node:test";
import assert from "node:assert/strict";
import { openrouterContextWindow } from "./openrouter-models.js";

test("janela de contexto vem do catálogo OpenRouter, com cache e sem quebrar em falhas", async () => {
  let calls = 0;
  const fake = (async () => {
    calls++;
    return new Response(
      JSON.stringify({
        data: [
          { id: "openai/gpt-4.1", context_length: 1047576 },
          { id: "sem/janela" },
        ],
      }),
    );
  }) as typeof fetch;
  assert.equal(await openrouterContextWindow("openai/gpt-4.1", fake), 1047576);
  assert.equal(await openrouterContextWindow("sem/janela", fake), null);
  assert.equal(await openrouterContextWindow("desconhecido/x", fake), null);
  assert.equal(calls, 1);
  assert.equal(await openrouterContextWindow("", fake), null);
});
