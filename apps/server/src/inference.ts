import OpenAI from "openai";
import type {
  FunctionTool,
  ResponseCreateParamsStreaming,
  Response as ModelResponse,
} from "openai/resources/responses/responses";
import { getAccessToken } from "./chatgpt-auth.js";
import {
  chatAccumulator,
  toChatMessages,
  toChatTools,
} from "./chat-completions.js";

type Dependencies = {
  fetch?: typeof fetch;
  getAccessToken?: (signal?: AbortSignal) => Promise<string>;
};
export interface CompletionOptions {
  project: {
    authMode?: string;
    model: string;
    apiKey?: string;
    openrouterApiKey?: string;
    openrouterProvider?: string;
    compatibleBaseUrl?: string;
    compatibleApiKey?: string;
    compatibleApi?: "chat" | "responses";
    reasoningEffort?:
      "auto" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  };
  input: any[];
  instructions?: string;
  tools?: FunctionTool[];
  signal: AbortSignal;
  onDelta?: (text: string) => void;
}

function failure(
  status?: number,
  code?: string | null,
  detail?: string,
): Error {
  const message =
    code === "context_length_exceeded"
      ? "O histórico excedeu a janela de contexto do modelo."
      : code === "subscription_sharing_usage_limit_exceeded"
        ? "Limite de uso do plano ChatGPT atingido. Gerencie o uso nas configurações do ChatGPT."
        : code === "subscription_sharing_usage_unavailable"
          ? "O uso do plano ChatGPT não está disponível para esta conta. Revise a conexão nas configurações."
          : status === 401
            ? "Credencial OpenAI inválida ou sessão ChatGPT expirada. Revise a conexão nas configurações."
            : status === 403
              ? "Esta conta não tem acesso ao modelo ou ao recurso solicitado."
              : status === 429
                ? "Limite de uso da OpenAI atingido. Consulte o uso da conta e tente novamente mais tarde."
                : "A solicitação à OpenAI falhou. Verifique a conexão e a disponibilidade do modelo.";
  const diagnostic = [status && `HTTP ${status}`, code, detail]
    .filter(Boolean)
    .join("; ");
  return Object.assign(
    new Error(diagnostic ? `${message} (${diagnostic})` : message),
    { code, status },
  );
}

export async function completeResponse(
  options: CompletionOptions,
  deps: Dependencies = {},
): Promise<ModelResponse> {
  const { project, input, instructions, tools = [], signal, onDelta } = options;
  signal.throwIfAborted();
  if (!Array.isArray(input))
    throw new Error("O contexto da OpenAI deve ser uma lista de mensagens.");
  const chatgpt = project.authMode === "chatgpt";
  const openrouter = project.authMode === "openrouter";
  const compatible = project.authMode === "compatible";
  const provider = openrouter
    ? "OpenRouter"
    : compatible
      ? "API compatível"
      : "OpenAI";
  const providerFailure = (
    status?: number,
    code?: string | null,
    detail?: string,
  ) => {
    const error = failure(status, code, detail);
    if (openrouter || compatible)
      error.message = error.message
        .replace(/OpenAI/g, provider)
        .replace(" ou sessão ChatGPT expirada", "");
    return error;
  };
  const compatibleBaseUrl = (
    project.compatibleBaseUrl?.trim() ||
    process.env.OPENAI_COMPATIBLE_BASE_URL ||
    ""
  ).replace(/\/+$/, "");
  if (compatible && !compatibleBaseUrl)
    throw new Error("Configure a URL base da API compatível no projeto.");
  const credential = chatgpt
    ? await (deps.getAccessToken || getAccessToken)(signal)
    : openrouter
      ? project.openrouterApiKey || process.env.OPENROUTER_API_KEY
      : compatible
        ? // Local servers usually need no key, but the SDK requires a value.
          project.compatibleApiKey ||
          process.env.OPENAI_COMPATIBLE_API_KEY ||
          "sem-chave"
        : project.apiKey || process.env.OPENAI_API_KEY;
  if (!credential)
    throw new Error(`Configure uma credencial ${provider} no projeto.`);
  const safeDetail = (detail?: string) =>
    detail?.split(credential).join("[credencial ocultada]");
  const client = new OpenAI({
    apiKey: credential,
    maxRetries: 0,
    baseURL: openrouter
      ? "https://openrouter.ai/api/v1"
      : compatible
        ? compatibleBaseUrl
        : "https://api.openai.com/v1",
    fetch: deps.fetch,
  });
  const rethrow = (error: unknown): never => {
    signal.throwIfAborted();
    // Local servers report context overflow in their own words (llama.cpp,
    // vLLM, LM Studio...). Normalizing the code lets the engine compact history.
    if (
      compatible &&
      error instanceof OpenAI.APIError &&
      error.code !== "context_length_exceeded" &&
      /context (length|size|window)|maximum context|exceeds? .*context|n_ctx|too many tokens|prompt is too long/i.test(
        error.message,
      )
    )
      throw providerFailure(
        error.status,
        "context_length_exceeded",
        safeDetail(error.message),
      );
    if (
      error instanceof OpenAI.APIError &&
      error.status === 400 &&
      (error.param?.startsWith("reasoning") ||
        (project.reasoningEffort &&
          project.reasoningEffort !== "auto" &&
          /reasoning|effort/i.test(error.message)))
    )
      throw new Error(
        "O modelo não aceitou o esforço de raciocínio selecionado. Escolha outro nível ou Padrão do modelo nas configurações.",
      );
    if (error instanceof OpenAI.APIError)
      throw providerFailure(
        error.status,
        error.code,
        safeDetail(error.message),
      );
    if (error instanceof OpenAI.APIConnectionError)
      throw providerFailure(
        undefined,
        undefined,
        compatible ? `sem resposta de ${compatibleBaseUrl}` : undefined,
      );
    throw error;
  };
  if (compatible && project.compatibleApi !== "responses") {
    try {
      const stream = await client.chat.completions.create(
        {
          model: project.model,
          messages: toChatMessages(instructions, input),
          ...(tools.length ? { tools: toChatTools(tools) } : {}),
          ...(project.reasoningEffort && project.reasoningEffort !== "auto"
            ? { reasoning_effort: project.reasoningEffort as any }
            : {}),
          stream: true,
        },
        { signal },
      );
      const acc = chatAccumulator();
      for await (const chunk of stream) {
        signal.throwIfAborted();
        if ((chunk as any).error)
          throw providerFailure(
            undefined,
            (chunk as any).error.code,
            safeDetail((chunk as any).error.message),
          );
        const piece = acc.push(chunk);
        if (piece) onDelta?.(piece);
      }
      if (acc.finishReason === "length")
        throw new Error(
          `A ${provider} encerrou a resposta antes da conclusão. Envie uma nova instrução para continuar.`,
        );
      return acc.result() as unknown as ModelResponse;
    } catch (error) {
      return rethrow(error);
    }
  }
  // Namespace tools are documented by the API but absent from this installed SDK's union.
  // Keep this cast at the wire boundary; no runtime conversion or tool renaming is needed.
  const request = {
    model: project.model,
    ...(openrouter && project.openrouterProvider?.trim()
      ? {
          provider: {
            only: [project.openrouterProvider.trim()],
            allow_fallbacks: false,
          },
        }
      : {}),
    ...(project.reasoningEffort && project.reasoningEffort !== "auto"
      ? { reasoning: { effort: project.reasoningEffort } }
      : {}),
    input,
    instructions,
    tools:
      chatgpt && tools.length
        ? [
            {
              type: "namespace",
              name: "deepcheck",
              description: "Ferramentas locais de investigação do DeepCheck.",
              tools,
            },
          ]
        : tools,
    stream: true,
    store: false,
  } as unknown as ResponseCreateParamsStreaming;
  try {
    const stream = await client.responses.create(request, { signal });
    let response: ModelResponse | undefined;
    for await (const event of stream) {
      signal.throwIfAborted();
      if (event.type === "response.output_text.delta") onDelta?.(event.delta);
      if (event.type === "response.completed") response = event.response;
      if (event.type === "response.failed")
        throw providerFailure(
          undefined,
          event.response.error?.code,
          safeDetail(event.response.error?.message),
        );
      if (event.type === "response.incomplete")
        throw new Error(
          `A ${provider} encerrou a resposta antes da conclusão. Envie uma nova instrução para continuar.`,
        );
      if (event.type === "error")
        throw providerFailure(undefined, event.code, safeDetail(event.message));
    }
    if (!response || response.status !== "completed")
      throw new Error(
        `O fluxo da ${provider} terminou sem uma resposta completa.`,
      );
    return response;
  } catch (error) {
    return rethrow(error);
  }
}

export async function listChatGPTModels(
  signal?: AbortSignal,
  deps: Dependencies = {},
): Promise<{ id: string; name: string }[]> {
  signal?.throwIfAborted();
  const token = await (deps.getAccessToken || getAccessToken)(signal);
  let response: globalThis.Response;
  try {
    response = await (deps.fetch || fetch)("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch {
    signal?.throwIfAborted();
    throw failure();
  }
  if (!response.ok) throw failure(response.status);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("A OpenAI retornou um catálogo de modelos inválido.");
  }
  if (
    !data ||
    typeof data !== "object" ||
    !("models" in data) ||
    !Array.isArray(data.models)
  )
    throw new Error("A OpenAI retornou um catálogo de modelos inválido.");
  return data.models
    .filter(
      (model: any) =>
        model?.visibility === "list" &&
        typeof model.slug === "string" &&
        model.slug,
    )
    .map((model: any) => ({
      id: model.slug,
      name:
        typeof model.display_name === "string" && model.display_name
          ? model.display_name
          : model.slug,
    }));
}
