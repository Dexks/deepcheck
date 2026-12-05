import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const scopes =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const credentialsSchema = z.object({
  clientId: z.string().min(1),
  subject: z.string().min(1),
  email: z.string().optional(),
  idToken: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number(),
  scopes: z.array(z.string()),
});
type Credentials = z.infer<typeof credentialsSchema>;
const storeSchema = z.object({
  hostId: z.string().min(1),
  registration: z
    .object({
      clientId: z.string().min(1),
      subject: z.string().min(1),
      email: z.string().optional(),
    })
    .optional(),
  credentials: credentialsSchema.optional(),
});
type Store = z.infer<typeof storeSchema>;
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  token_type: z.string().refine((v) => v.toLowerCase() === "bearer"),
  scope: z.string().optional(),
});

// The protected directory and its atomic replacements belong only to this app.
async function protect(path: string, directory: boolean) {
  if (process.platform !== "win32") {
    await chmod(path, directory ? 0o700 : 0o600);
    return;
  }
  const run = promisify(execFile);
  const account = process.env.USERDOMAIN
    ? `${process.env.USERDOMAIN}\\${userInfo().username}`
    : userInfo().username;
  await run("icacls.exe", [path, "/reset"], { windowsHide: true });
  await run(
    "icacls.exe",
    [
      path,
      "/inheritance:r",
      "/grant:r",
      `${account}:${directory ? "(OI)(CI)" : ""}F`,
    ],
    { windowsHide: true },
  );
}

export function createChatgptAuth(
  options: {
    directory?: string;
    fetch?: typeof fetch;
    keys?: Parameters<typeof jwtVerify>[1];
    now?: () => number;
    loginTimeoutMs?: number;
  } = {},
) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const directory =
    options.directory ||
    resolve(process.env.DATA_DIR || resolve(root, "data"), "auth");
  const path = resolve(directory, "chatgpt.json");
  const request = options.fetch || fetch;
  const now = options.now || Date.now;
  const keys =
    options.keys ||
    createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
  let store: Store;
  let loaded: Promise<void> | undefined;
  let queue = Promise.resolve();
  let refreshing: Promise<string> | undefined;
  let error: string | undefined;
  let generation = 0;
  let pending:
    | { server: Server; timer: NodeJS.Timeout; controller: AbortController }
    | undefined;

  async function locked<T>(fn: () => Promise<T>): Promise<T> {
    const task = queue.then(fn);
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  async function persist(value: Store) {
    const temporary = resolve(directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(value), {
        mode: 0o600,
        flag: "wx",
      });
      await protect(temporary, false);
      await rename(temporary, path);
      store = value;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async function load() {
    loaded ??= (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await protect(directory, true);
      try {
        await protect(path, false);
        store = storeSchema.parse(JSON.parse(await readFile(path, "utf8")));
      } catch (e) {
        // icacls has no ENOENT code; check the file separately before deciding it is absent.
        try {
          await readFile(path);
        } catch (missing) {
          if ((missing as NodeJS.ErrnoException).code === "ENOENT") {
            await persist({ hostId: `urn:uuid:${randomUUID()}` });
            return;
          }
        }
        throw e;
      }
    })();
    await loaded;
  }
  function closeLogin() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.controller.abort();
    pending.server.close();
    pending.server.closeIdleConnections();
    pending = undefined;
  }
  async function token(form: Record<string, string>, signal?: AbortSignal) {
    const response = await request(`${issuer}/api/accounts/oauth/token`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...form, resource }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(
        response.status === 400 || response.status === 401
          ? "A autorização ChatGPT expirou ou foi recusada. Conecte novamente."
          : "Não foi possível renovar a conexão com ChatGPT. Tente novamente.",
      );
    return tokenSchema.parse(await response.json());
  }
  async function identity(idToken: string, clientId: string, nonce?: string) {
    const { payload } = await jwtVerify(idToken, keys, {
      issuer,
      audience: clientId,
      requiredClaims: ["sub", "exp", "iat"],
      clockTolerance: 5,
    });
    if (nonce !== undefined && payload.nonce !== nonce)
      throw new Error("Nonce da autorização ChatGPT inválido.");
    if (typeof payload.sub !== "string" || !payload.sub)
      throw new Error("Identidade ChatGPT inválida.");
    return {
      subject: payload.sub,
      email: typeof payload.email === "string" ? payload.email : undefined,
    };
  }
  async function getStatus() {
    await load();
    return {
      connected: !!store.credentials,
      email: store.credentials?.email,
      planEnabled: !!store.credentials?.scopes.includes(
        "chatgpt.tokens.use.direct",
      ),
      connecting: !!pending,
      ...(error ? { error } : {}),
    };
  }
  async function startLogin() {
    await load();
    return locked(startLoginAttempt);
  }
  async function startLoginAttempt() {
    await load();
    closeLogin();
    error = undefined;
    const epoch = ++generation;
    const verifier = randomBytes(48).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const registration = store.registration;
    const controller = new AbortController();
    let used = false;
    let redirectUri: string;
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'",
      );
      const callback = new URL(req.url || "/", redirectUri);
      if (
        req.method !== "GET" ||
        callback.pathname !== "/auth/callback" ||
        req.headers.host !== new URL(redirectUri).host
      ) {
        res.writeHead(404).end("Não encontrado.");
        return;
      }
      const receivedState = Buffer.from(
        callback.searchParams.get("state") || "",
      );
      const expectedState = Buffer.from(state);
      if (
        receivedState.length !== expectedState.length ||
        !timingSafeEqual(receivedState, expectedState)
      ) {
        res.writeHead(400).end("Estado da autorização inválido.");
        return;
      }
      if (used || epoch !== generation) {
        res.writeHead(400).end("Autorização já utilizada.");
        return;
      }
      used = true;
      try {
        if (callback.searchParams.has("error"))
          throw new Error("A conexão com ChatGPT não foi autorizada.");
        const suppliedClient = callback.searchParams.get("client_id");
        const clientId = registration?.clientId || suppliedClient;
        if (
          !clientId ||
          clientId === "dynamic_agent_client" ||
          (registration &&
            suppliedClient &&
            suppliedClient !== registration.clientId)
        )
          throw new Error("Registro ChatGPT retornou client_id inválido.");
        const code = callback.searchParams.get("code");
        if (!code) throw new Error("Código da autorização ChatGPT ausente.");
        const tokens = await token(
          {
            grant_type: "authorization_code",
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
          },
          controller.signal,
        );
        if (
          !tokens.id_token ||
          !tokens.refresh_token ||
          tokens.scope === undefined
        )
          throw new Error(
            "A autorização ChatGPT não retornou as credenciais necessárias.",
          );
        const account = await identity(tokens.id_token, clientId, nonce);
        if (registration && registration.subject !== account.subject)
          throw new Error(
            "A conta retornada difere da conta ChatGPT selecionada.",
          );
        await locked(async () => {
          if (epoch !== generation || controller.signal.aborted)
            throw new Error("Autorização cancelada.");
          const credentials: Credentials = {
            ...account,
            clientId,
            idToken: tokens.id_token!,
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token!,
            expiresAt: now() + tokens.expires_in * 1000,
            scopes: tokens.scope!.split(/\s+/).filter(Boolean),
          };
          await persist({
            hostId: store.hostId,
            registration: { clientId, ...account },
            credentials,
          });
        });
        res.end(
          "ChatGPT conectado. Você pode fechar esta janela e voltar ao DeepCheck.",
        );
      } catch (e) {
        error =
          e instanceof Error && !e.message.includes("JWT")
            ? e.message
            : "Não foi possível validar a identidade ChatGPT. Conecte novamente.";
        res.writeHead(400).end(error);
      } finally {
        if (pending?.server === server) closeLogin();
        else server.close();
      }
    });
    await new Promise<void>((accept, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", accept);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Callback local indisponível.");
    redirectUri = `http://127.0.0.1:${address.port}/auth/callback`;
    const timer = setTimeout(
      () => {
        error = "O tempo para conectar ChatGPT terminou. Tente novamente.";
        closeLogin();
      },
      options.loginTimeoutMs || 5 * 60 * 1000,
    );
    timer.unref();
    server.unref();
    pending = { server, timer, controller };
    const url = new URL(`${issuer}/api/accounts/authorize`);
    const params: Record<string, string> = {
      client_id: registration?.clientId || "dynamic_agent_client",
      ext_agent_host_id: store.hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: scopes,
      resource,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    };
    if (!registration) params.agent_name_hint = "DeepCheck";
    // Keep ID tokens in the backend; returning users select their account in
    // the browser instead of receiving an id_token_hint in the frontend URL.
    if (registration?.email) params.login_hint = registration.email;
    url.search = new URLSearchParams(params).toString();
    return { url: url.toString() };
  }
  async function getAccessToken(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    await load();
    const current = store.credentials;
    if (!current)
      throw new Error(
        "Conecte sua conta ChatGPT nas configurações do projeto.",
      );
    if (!current.scopes.includes("chatgpt.tokens.use.direct"))
      throw new Error(
        "O uso do plano ChatGPT não foi autorizado. Conecte novamente e autorize o uso do plano.",
      );
    if (current.expiresAt > now() + 60000) return current.accessToken;
    if (!refreshing) {
      const epoch = generation;
      refreshing = (async () => {
        const tokens = await token({
          grant_type: "refresh_token",
          client_id: current.clientId,
          refresh_token: current.refreshToken,
        });
        if (tokens.id_token) {
          const account = await identity(tokens.id_token, current.clientId);
          if (account.subject !== current.subject)
            throw new Error("A identidade ChatGPT mudou durante a renovação.");
        }
        return locked(async () => {
          if (epoch !== generation || store.credentials !== current)
            throw new Error(
              "A conexão ChatGPT foi alterada durante a renovação.",
            );
          const renewed = {
            ...current,
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token || current.refreshToken,
            idToken: tokens.id_token || current.idToken,
            expiresAt: now() + tokens.expires_in * 1000,
            scopes:
              tokens.scope === undefined
                ? current.scopes
                : tokens.scope.split(/\s+/).filter(Boolean),
          };
          await persist({ ...store, credentials: renewed });
          if (!renewed.scopes.includes("chatgpt.tokens.use.direct"))
            throw new Error(
              "O uso do plano ChatGPT não está autorizado. Conecte novamente.",
            );
          return renewed.accessToken;
        });
      })()
        .catch((e) => {
          error = e instanceof Error ? e.message : "Falha ao renovar ChatGPT.";
          throw e;
        })
        .finally(() => {
          refreshing = undefined;
        });
    }
    const access = await refreshing;
    signal?.throwIfAborted();
    return access;
  }
  async function disconnect() {
    await load();
    const credentials = await locked(async () => {
      ++generation;
      closeLogin();
      const credentials = store.credentials;
      await persist({ hostId: store.hostId, registration: store.registration });
      return credentials;
    });
    error = undefined;
    if (credentials) {
      try {
        const discovery = await request(
          `${issuer}/.well-known/openid-configuration`,
          { signal: AbortSignal.timeout(10000) },
        );
        if (!discovery.ok) throw new Error();
        const configuration = (await discovery.json()) as {
          revocation_endpoint?: string;
        };
        const endpoint = new URL(configuration.revocation_endpoint || "");
        if (endpoint.origin !== issuer) throw new Error();
        const response = await request(endpoint, {
          method: "POST",
          redirect: "error",
          body: new URLSearchParams({
            token: credentials.refreshToken,
            token_type_hint: "refresh_token",
            client_id: credentials.clientId,
          }),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error();
      } catch {
        error =
          "Conexão removida localmente. A revogação remota não foi confirmada; você também pode desconectar o aplicativo nas configurações do ChatGPT.";
      }
    }
    return getStatus();
  }
  return { startLogin, getStatus, getAccessToken, disconnect, closeLogin };
}

const auth = createChatgptAuth();
export const { startLogin, getStatus, getAccessToken, disconnect, closeLogin } =
  auth;
