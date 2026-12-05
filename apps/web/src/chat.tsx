import { useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

export type Message = {
  id: string;
  role: string;
  content: string;
  createdAt: string;
  agentId?: string;
};

type ToolCall = {
  name: string;
  args: unknown;
  rawArgs: string;
  callId?: string;
};
export type TimelineItem =
  | { kind: "message"; message: Message }
  | {
      kind: "tools";
      key: string;
      tools: {
        id: string;
        call?: Message;
        result?: Message;
        parsed: ToolCall;
        output: unknown;
        agentId?: string;
      }[];
    };

const parse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Pairs each tool_call with its tool_result and groups consecutive tool rows. */
export function buildTimeline(messages: Message[]): TimelineItem[] {
  const results = new Map<string, Message>();
  for (const m of messages)
    if (m.role === "tool_result") {
      const callId = parse(m.content)?.callId;
      if (callId) results.set(callId, m);
    }
  const used = new Set<string>();
  const items: TimelineItem[] = [];
  for (const m of messages) {
    if (m.role !== "tool_call" && m.role !== "tool_result") {
      items.push({ kind: "message", message: m });
      continue;
    }
    if (used.has(m.id)) continue;
    const data = parse(m.content) || {};
    const call = m.role === "tool_call" ? m : undefined;
    const result =
      m.role === "tool_result" ? m : data.callId ? results.get(data.callId) : undefined;
    if (result) used.add(result.id);
    const resultData = result ? parse(result.content) : undefined;
    const rawArgs = typeof data.arguments === "string" ? data.arguments : "";
    const entry = {
      id: m.id,
      call,
      result,
      parsed: {
        name: data.name || resultData?.name || "ferramenta",
        args: rawArgs ? (parse(rawArgs) ?? rawArgs) : undefined,
        rawArgs,
        callId: data.callId,
      },
      output: resultData ? resultData.result : undefined,
      agentId: m.agentId,
    };
    const last = items[items.length - 1];
    if (last?.kind === "tools") last.tools.push(entry);
    else items.push({ kind: "tools", key: m.id, tools: [entry] });
  }
  return items;
}

const icons: [RegExp, string][] = [
  [/report/, "▤"],
  [/finding/, "⚑"],
  [/databox/, "▦"],
  [/evidence/, "⌕"],
  [/agent|message/, "⇆"],
  [/bash|shell|exec|command/, "$"],
  [/browser|page|click|navigate|screenshot|type/, "◱"],
  [/crawl|spider|map/, "⌖"],
  [/http|request|fetch/, "⇄"],
];
const iconFor = (name: string) =>
  icons.find(([re]) => re.test(name))?.[1] || "⌘";

const short = (value: unknown, max = 110) => {
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
};

/** One-line human summary of a call's arguments. */
function summarize(args: unknown): string {
  if (!args || typeof args !== "object") return args ? short(args) : "";
  const a = args as Record<string, unknown>;
  if (typeof a.url === "string")
    return short(`${typeof a.method === "string" ? a.method.toUpperCase() + " " : ""}${a.url}`);
  for (const key of [
    "command",
    "code",
    "query",
    "title",
    "task",
    "message",
    "content",
    "operation",
    "section",
    "target",
    "name",
    "id",
  ])
    if (typeof a[key] === "string" && a[key]) return short(a[key]);
  const first = Object.entries(a).find(([, v]) => typeof v !== "object");
  return first ? short(`${first[0]}: ${first[1]}`) : "";
}

const pretty = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

function ReportPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="report-path">
      Relatório salvo: {path}
      <button
        className="report-copy"
        onClick={() =>
          void navigator.clipboard
            .writeText(path)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? "Copiado" : "Copiar caminho"}
      </button>
    </div>
  );
}

const markdownComponents: Components = {
  a: ({ node: _node, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer" />
  ),
};

/** Agent text rendered as GitHub-flavoured Markdown; raw HTML stays escaped. */
export function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="message-content markdown">
      <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {content}
      </Markdown>
    </div>
  );
}

export function PlainContent({ content }: { content: string }) {
  return <div className="message-content">{content}</div>;
}

export function ToolGroup({
  item,
  onDelete,
  canDelete,
}: {
  item: Extract<TimelineItem, { kind: "tools" }>;
  onDelete: (id: string) => void;
  canDelete: boolean;
}) {
  const [open, setOpen] = useState(item.tools.length <= 3);
  const errors = item.tools.filter(
    (t) => t.output && typeof t.output === "object" && "error" in (t.output as object),
  ).length;
  const running = item.tools.filter((t) => !t.result).length;
  return (
    <div className="tool-group">
      {item.tools.length > 3 && (
        <button className="tool-group-toggle" onClick={() => setOpen(!open)}>
          <span className="tool-chevron">{open ? "▾" : "▸"}</span>
          {item.tools.length} ferramentas usadas
          {running > 0 && <span className="tool-status running">{running} em execução</span>}
          {errors > 0 && <span className="tool-status error">{errors} com erro</span>}
        </button>
      )}
      {open &&
        item.tools.map((tool) => (
          <ToolCard
            key={tool.id}
            tool={tool}
            onDelete={() => onDelete(tool.id)}
            canDelete={canDelete}
          />
        ))}
    </div>
  );
}

function ToolCard({
  tool,
  onDelete,
  canDelete,
}: {
  tool: Extract<TimelineItem, { kind: "tools" }>["tools"][number];
  onDelete: () => void;
  canDelete: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { name, args } = tool.parsed;
  const output = tool.output as any;
  const failed = output && typeof output === "object" && "error" in output;
  const status = !tool.result ? "running" : failed ? "error" : "ok";
  const reportPath =
    name === "generate_report" && typeof output?.path === "string"
      ? output.path
      : "";
  return (
    <div className={`tool-card ${status}`}>
      <div className="tool-row">
        <button
          className="tool-head"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          <span className="tool-icon">{iconFor(name)}</span>
          <span className="tool-name">{name}</span>
          <span className="tool-summary">{summarize(args)}</span>
          {tool.agentId && tool.agentId !== "main" && (
            <span className="tool-agent">{tool.agentId.slice(0, 8)}</span>
          )}
          <span className={`tool-status ${status}`}>
            {status === "running" ? "executando…" : status === "error" ? "✗ erro" : "✓"}
          </span>
        </button>
        <DeleteButton onClick={onDelete} disabled={!canDelete} label="Excluir chamada e resultado" />
      </div>
      {reportPath && <ReportPath path={reportPath} />}
      {open && (
        <div className="tool-details">
          {tool.parsed.rawArgs && (
            <section>
              <h4>Argumentos</h4>
              <pre>{pretty(args)}</pre>
            </section>
          )}
          <section>
            <h4>{failed ? "Erro" : "Resultado"}</h4>
            <pre>
              {tool.result
                ? failed
                  ? String(output.error)
                  : pretty(output)
                : "Aguardando resultado…"}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
}

export function DeleteButton({
  onClick,
  disabled,
  label = "Excluir mensagem",
}: {
  onClick: () => void;
  disabled: boolean;
  label?: string;
}) {
  return (
    <button
      className="message-delete"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={disabled ? "Interrompa a execução para excluir" : label}
    >
      ✕
    </button>
  );
}

const compact = (n: number) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1) + "M"
    : n >= 1000
      ? Math.round(n / 1000) + "k"
      : String(n);

/** Context usage of the principal agent (OpenRouter only). */
export function ContextMeter({
  tokens,
  window,
}: {
  tokens?: number | null;
  window?: number | null;
}): ReactNode {
  if (tokens == null) return null;
  if (!window)
    return (
      <span className="context-meter" title="Tokens no contexto do agente principal">
        Contexto {compact(tokens)}
      </span>
    );
  const pct = Math.min(100, (tokens / window) * 100);
  const level = pct >= 90 ? "high" : pct >= 70 ? "mid" : "low";
  return (
    <span
      className={`context-meter ${level}`}
      title={`${tokens.toLocaleString("pt-BR")} de ${window.toLocaleString("pt-BR")} tokens no contexto do agente principal`}
    >
      <span className="context-bar">
        <span style={{ width: pct + "%" }} />
      </span>
      {pct < 1 && pct > 0 ? "<1" : Math.round(pct)}% · {compact(tokens)}/{compact(window)}
    </span>
  );
}
