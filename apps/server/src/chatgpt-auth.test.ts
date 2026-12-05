import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from "jose";
import { createChatgptAuth } from "./chatgpt-auth.js";

test("OAuth valida PKCE, state, nonce, client_id e JWT; refresh concorrente rotaciona atomicamente", async () => {
  const directory = await mkdtemp(join(tmpdir(), "deepcheck-auth-"));
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const keys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256" }],
  });
  let authorization: URL;
  let clock = Date.now();
  let exchanges = 0;
  let refreshes = 0;
  let badNonce = false;
  let wrongSubject = false;
  let lastRefresh = "";
  const calls: URLSearchParams[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("openid-configuration"))
      return Response.json({
        revocation_endpoint: "https://auth.openai.com/revoke",
      });
    if (url.endsWith("/revoke")) return new Response(null, { status: 200 });
    assert.equal(url, "https://auth.openai.com/api/accounts/oauth/token");
    const form = new URLSearchParams(init?.body as URLSearchParams);
    calls.push(form);
    assert.equal(form.get("client_id"), "oaiapp_test");
    assert.equal(form.get("resource"), "https://api.openai.com/v1");
    assert.equal(form.has("client_secret"), false);
    if (form.get("grant_type") === "refresh_token") {
      refreshes++;
      lastRefresh = form.get("refresh_token")!;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json({
        access_token: "access-rotated",
        refresh_token: "refresh-rotated",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    exchanges++;
    assert.equal(
      form.get("redirect_uri"),
      authorization.searchParams.get("redirect_uri"),
    );
    assert.equal(
      createHash("sha256")
        .update(form.get("code_verifier")!)
        .digest("base64url"),
      authorization.searchParams.get("code_challenge"),
    );
    const idToken = await new SignJWT({
      nonce: badNonce ? "wrong" : authorization.searchParams.get("nonce"),
      email: "test@example.invalid",
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer("https://auth.openai.com")
      .setAudience("oaiapp_test")
      .setSubject(wrongSubject ? "different-account" : "test-subject")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    return Response.json({
      access_token: "access-original",
      refresh_token: "refresh-original",
      id_token: idToken,
      token_type: "Bearer",
      expires_in: 120,
      scope:
        "openid email profile offline_access resource.invoke chatgpt.tokens.use.direct",
    });
  };
  const auth = createChatgptAuth({
    directory,
    fetch: mockFetch,
    keys,
    now: () => clock,
  });
  const begin = async () => {
    authorization = new URL((await auth.startLogin()).url);
    return authorization;
  };
  const callback = async (values: Record<string, string>) => {
    const url = new URL(authorization.searchParams.get("redirect_uri")!);
    url.search = new URLSearchParams({
      state: authorization.searchParams.get("state")!,
      code: "test-code",
      ...values,
    }).toString();
    return fetch(url);
  };
  try {
    await begin();
    assert.equal(
      authorization!.searchParams.get("client_id"),
      "dynamic_agent_client",
    );
    assert.equal(
      authorization!.searchParams.get("agent_name_hint"),
      "DeepCheck",
    );
    assert.equal(
      new URL(authorization!.searchParams.get("redirect_uri")!).hostname,
      "127.0.0.1",
    );
    const hostId = authorization!.searchParams.get("ext_agent_host_id");
    assert.equal(
      (await callback({ state: "incorrect", client_id: "oaiapp_test" })).status,
      400,
    );
    assert.equal(
      (
        await callback({
          state: "é".repeat(authorization!.searchParams.get("state")!.length),
          client_id: "oaiapp_test",
        })
      ).status,
      400,
    );
    assert.equal(exchanges, 0);
    assert.equal(
      (await callback({ client_id: "dynamic_agent_client" })).status,
      400,
    );
    assert.equal(exchanges, 0);
    await begin();
    badNonce = true;
    assert.equal((await callback({ client_id: "oaiapp_test" })).status, 400);
    assert.equal((await auth.getStatus()).connected, false);
    await begin();
    badNonce = false;
    assert.equal((await callback({ client_id: "oaiapp_test" })).status, 200);
    assert.deepEqual(await auth.getStatus(), {
      connected: true,
      email: "test@example.invalid",
      planEnabled: true,
      connecting: false,
    });
    assert.equal(await auth.getAccessToken(), "access-original");
    const saved = JSON.parse(
      await readFile(join(directory, "chatgpt.json"), "utf8"),
    );
    assert.equal(saved.credentials.clientId, "oaiapp_test");
    if (process.platform !== "win32") {
      assert.equal((await stat(directory)).mode & 0o777, 0o700);
      assert.equal(
        (await stat(join(directory, "chatgpt.json"))).mode & 0o777,
        0o600,
      );
    }
    clock += 70000;
    assert.deepEqual(
      await Promise.all(
        Array.from({ length: 15 }, () => auth.getAccessToken()),
      ),
      Array(15).fill("access-rotated"),
    );
    assert.equal(refreshes, 1);
    assert.equal(lastRefresh, "refresh-original");
    const rotated = JSON.parse(
      await readFile(join(directory, "chatgpt.json"), "utf8"),
    );
    assert.equal(rotated.credentials.refreshToken, "refresh-rotated");
    assert.equal(rotated.credentials.accessToken, "access-rotated");
    assert.ok(rotated.credentials.scopes.includes("chatgpt.tokens.use.direct"));
    await begin();
    assert.equal(authorization!.searchParams.get("client_id"), "oaiapp_test");
    assert.equal(authorization!.searchParams.get("id_token_hint"), null);
    assert.ok(!authorization!.toString().includes(saved.credentials.idToken));
    assert.equal(authorization!.searchParams.get("agent_name_hint"), null);
    assert.equal(authorization!.searchParams.get("ext_agent_host_id"), hostId);
    const before = exchanges;
    assert.equal((await callback({ client_id: "oaiapp_other" })).status, 400);
    assert.equal(exchanges, before);
    assert.equal(await auth.getAccessToken(), "access-rotated");
    await begin();
    wrongSubject = true;
    assert.equal((await callback({})).status, 400);
    assert.equal(await auth.getAccessToken(), "access-rotated");
    await auth.disconnect();
    const disconnected = JSON.parse(
      await readFile(join(directory, "chatgpt.json"), "utf8"),
    );
    assert.equal(disconnected.credentials, undefined);
    assert.equal(disconnected.registration.clientId, "oaiapp_test");
    await assert.rejects(auth.getAccessToken(), /Conecte sua conta/);
    const restarted = createChatgptAuth({ directory, fetch: mockFetch, keys });
    try {
      const next = new URL((await restarted.startLogin()).url);
      assert.equal(next.searchParams.get("ext_agent_host_id"), hostId);
      assert.equal(next.searchParams.get("id_token_hint"), null);
    } finally {
      restarted.closeLogin();
    }
    assert.ok(calls.length > 0);
  } finally {
    auth.closeLogin();
    await rm(directory, { recursive: true, force: true });
  }
});

test("callback expira e fecha listener sem alterar a sessão", async () => {
  const directory = await mkdtemp(join(tmpdir(), "deepcheck-auth-timeout-"));
  const auth = createChatgptAuth({ directory, loginTimeoutMs: 25 });
  try {
    await auth.startLogin();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const status = await auth.getStatus();
    assert.equal(status.connecting, false);
    assert.equal(status.connected, false);
    assert.match(status.error!, /tempo/);
  } finally {
    auth.closeLogin();
    await rm(directory, { recursive: true, force: true });
  }
});

test("logins simultâneos mantêm somente o último listener e cancelamento o encerra", async () => {
  const directory = await mkdtemp(join(tmpdir(), "deepcheck-auth-concurrent-"));
  const auth = createChatgptAuth({ directory });
  try {
    const [first, second] = await Promise.all([
      auth.startLogin(),
      auth.startLogin(),
    ]);
    const firstCallback = new URL(first.url).searchParams.get("redirect_uri")!;
    const secondCallback = new URL(second.url).searchParams.get(
      "redirect_uri",
    )!;
    await assert.rejects(fetch(firstCallback));
    assert.equal((await fetch(secondCallback)).status, 400);
    auth.closeLogin();
    await assert.rejects(fetch(secondCallback));
    assert.equal((await auth.getStatus()).connecting, false);
  } finally {
    auth.closeLogin();
    await rm(directory, { recursive: true, force: true });
  }
});
