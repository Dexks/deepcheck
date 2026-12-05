import { test } from "node:test";
import assert from "node:assert/strict";
import { parallel } from "./engine.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("cada agente mantém dez vagas independentes e preserva a ordem dos resultados", async () => {
  const hold = gate();
  const started = [0, 0];
  const run = (agent: number) =>
    parallel(
      Array.from({ length: 23 }, (_, i) => i),
      async (i) => {
        started[agent]++;
        await hold.promise;
        return i * 2;
      },
    );
  const a = run(0);
  const b = run(1);
  assert.deepEqual(started, [10, 10]);
  hold.release();
  const results = await Promise.all([a, b]);
  assert.deepEqual(
    results[0],
    Array.from({ length: 23 }, (_, i) => i * 2),
  );
  assert.deepEqual(results[0], results[1]);
});

test("interrupção impede novos despachos e aguarda ferramentas em andamento", async () => {
  const controller = new AbortController();
  const hold = gate();
  let started = 0;
  let finished = 0;
  const job = parallel(
    Array.from({ length: 30 }),
    async () => {
      started++;
      await hold.promise;
      finished++;
    },
    controller.signal,
  );
  controller.abort();
  hold.release();
  await assert.rejects(job, { name: "AbortError" });
  assert.equal(started, 10);
  assert.equal(finished, 10);
});

test("falha espera chamadas em andamento e não despacha trabalho restante", async () => {
  const hold = gate();
  let started = 0;
  let finished = 0;
  const job = parallel(
    Array.from({ length: 30 }, (_, i) => i),
    async (i) => {
      started++;
      if (i === 0) throw new Error("falha conhecida");
      await hold.promise;
      finished++;
    },
  );
  await Promise.resolve();
  hold.release();
  await assert.rejects(job, /falha conhecida/);
  assert.equal(started, 10);
  assert.equal(finished, 9);
});
