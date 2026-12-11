// Adapter between the Responses-style items the engine keeps in its history and
// the Chat Completions wire format, which is what most OpenAI-compatible servers
// (Ollama, LM Studio, llama.cpp, vLLM, LocalAI, ...) implement.
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type { FunctionTool } from "openai/resources/responses/responses";

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part: any) =>
            typeof part === "string"
              ? part
              : typeof part?.text === "string"
                ? part.text
                : "",
          )
          .join("")
      : "";

export function toChatMessages(
  instructions: string | undefined,
  input: any[],
): ChatCompletionMessageParam[] {
  const messages: ChatCompletionMessageParam[] = [];
  if (instructions) messages.push({ role: "system", content: instructions });
  for (const item of input) {
    if (item?.type === "function_call") {
      const call = {
        id: item.call_id,
        type: "function" as const,
        function: { name: item.name, arguments: item.arguments || "{}" },
      };
      const last = messages[messages.length - 1];
      // Calls from the same model turn belong to one assistant message.
      if (last?.role === "assistant")
        last.tool_calls = [...(last.tool_calls || []), call];
      else
        messages.push({ role: "assistant", content: null, tool_calls: [call] });
    } else if (item?.type === "function_call_output") {
      messages.push({
        role: "tool",
        tool_call_id: item.call_id,
        content:
          typeof item.output === "string"
            ? item.output
            : JSON.stringify(item.output),
      });
    } else if (item?.role && (!item.type || item.type === "message")) {
      const content = text(item.content);
      if (item.role === "assistant") {
        if (content) messages.push({ role: "assistant", content });
      } else
        messages.push({
          role: item.role === "user" ? "user" : "system",
          content,
        });
    }
    // Reasoning and other provider-specific items have no Chat equivalent.
  }
  return messages;
}

export const toChatTools = (tools: FunctionTool[]): ChatCompletionTool[] =>
  tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: (tool.parameters || { type: "object", properties: {} }) as Record<string, unknown>,
    },
  }));

/** Accumulates streamed Chat Completions chunks into a Responses-shaped result. */
export function chatAccumulator() {
  let content = "";
  let finishReason: string | null = null;
  let usage: { input_tokens: number; output_tokens: number } | undefined;
  const calls: { id?: string; name: string; arguments: string }[] = [];
  const slots = new Map<number, number>();
  return {
    push(chunk: any): string {
      if (chunk?.usage)
        usage = {
          input_tokens: chunk.usage.prompt_tokens || 0,
          output_tokens: chunk.usage.completion_tokens || 0,
        };
      const choice = chunk?.choices?.[0];
      if (!choice) return "";
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || {};
      for (const [position, part] of (delta.tool_calls || []).entries()) {
        const index = typeof part.index === "number" ? part.index : position;
        let slot = slots.get(index);
        // Some servers reuse index 0 for every complete call; a new id starts a new call.
        if (
          slot === undefined ||
          (part.id && calls[slot].id && calls[slot].id !== part.id)
        ) {
          slot = calls.push({ name: "", arguments: "" }) - 1;
          slots.set(index, slot);
        }
        const call = calls[slot];
        if (part.id) call.id = part.id;
        if (part.function?.name) call.name += part.function.name;
        if (part.function?.arguments) call.arguments += part.function.arguments;
      }
      const piece = typeof delta.content === "string" ? delta.content : "";
      content += piece;
      return piece;
    },
    get finishReason() {
      return finishReason;
    },
    result() {
      const output: any[] = [];
      if (content)
        output.push({
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: content, annotations: [] }],
        });
      calls.forEach((call, i) =>
        output.push({
          type: "function_call",
          call_id: call.id || `call_${Date.now().toString(36)}_${i}`,
          name: call.name,
          arguments: call.arguments || "{}",
          status: "completed",
        }),
      );
      return { status: "completed", output, output_text: content, usage };
    },
  };
}
