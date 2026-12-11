import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  buildTimeline,
  ContextMeter,
  DeleteButton,
  MarkdownContent,
  PlainContent,
  ToolGroup,
  type Message,
} from "./chat";

type Project = {
  id: string;
  name: string;
  urls: string[];
  prompt: string;
  model: string;
  reasoningEffort?: string;
  hasOpenrouterApiKey?: boolean;
  openrouterProvider?: string;
  hasApiKey: boolean;
  compatibleBaseUrl?: string;
  compatibleApi?: "chat" | "responses";
  hasCompatibleApiKey?: boolean;
  hasCompatibleBaseUrl?: boolean;
  authMode?: AuthMode;
};
type AuthMode = "api_key" | "chatgpt" | "openrouter" | "compatible";
type Chat = {
  id: string;
  projectId: string;
  title: string;
  status: string;
  active?: boolean;
  messages?: Message[];
  contextTokens?: number | null;
  contextWindow?: number | null;
};
type Prompts = { recon: string; analysis: string; exploration: string };
const promptButtons: [keyof Prompts, string][] = [
  ["recon", "Recon"],
  ["analysis", "Análise"],
  ["exploration", "Exploração"],
];
type Finding = {
  id: string;
  title: string;
  url: string;
  type: string;
  description: string;
  tag: string;
  evidenceIds: string[];
  severity: string;
  recommendation: string;
  origin?: string;
  createdAt?: string;
};
type Databox = {
  id: string;
  nome: string;
  global: boolean;
  texto: string;
  chatId?: string;
};
let sessionToken = "";
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  if (method !== "GET" && !sessionToken) {
    const session = await fetch("/api/session");
    if (!session.ok)
      throw new Error("Não foi possível iniciar a sessão local.");
    sessionToken = (await session.json()).token;
  }
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "X-Session-Token": sessionToken }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(
      data.message || data.error || `A operação falhou (${response.status}).`,
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input, button, textarea")?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "Tab") {
        const items = ref.current?.querySelectorAll<HTMLElement>(
          'button, input, textarea, select, [tabindex="0"]',
        );
        if (!items?.length) return;
        if (event.shiftKey && document.activeElement === items[0]) {
          event.preventDefault();
          items[items.length - 1].focus();
        }
        if (
          !event.shiftKey &&
          document.activeElement === items[items.length - 1]
        ) {
          event.preventDefault();
          items[0].focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="modal"
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Fechar"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]),
    [projectId, setProjectId] = useState("");
  const [chats, setChats] = useState<Chat[]>([]),
    [chatId, setChatId] = useState(""),
    [chat, setChat] = useState<Chat | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]),
    [boxes, setBoxes] = useState<Databox[]>([]);
  const [evidence, setEvidence] = useState<unknown>(null);
  const [tab, setTab] = useState<"chat" | "findings">("chat"),
    [modal, setModal] = useState<"project" | "settings" | "boxes" | null>(null);
  const [error, setError] = useState(""),
    [draft, setDraft] = useState(""),
    [streams, setStreams] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState(""),
    [finding, setFinding] = useState<Finding | null>(null),
    [box, setBox] = useState<Databox | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const [prompts, setPrompts] = useState<Prompts | null>(null);
  const [expanded, setExpanded] = useState(
    () => localStorage.getItem("deepcheck:composer-expanded") === "1",
  );
  useEffect(() => {
    localStorage.setItem("deepcheck:composer-expanded", expanded ? "1" : "0");
  }, [expanded]);
  // Auto-grow the composer up to its CSS max-height; expanded mode has a fixed height.
  useEffect(() => {
    const el = composerInput.current;
    if (!el) return;
    el.style.height = "";
    if (!expanded) el.style.height = el.scrollHeight + 2 + "px";
  }, [draft, expanded]);
  const project = projects.find((p) => p.id === projectId);
  const active = Boolean(chat?.active || chat?.status === "running");
  const attempt = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível concluir a operação.",
      );
    }
  };
  const loadProjects = async () => {
    const items = await api<Project[]>("/projects");
    setProjects(items);
    return items;
  };
  const loadChat = async (id: string) => {
    const item = await api<Chat>(`/chats/${id}`);
    setChat((current) => (!current || current.id === id ? item : current));
  };
  const loadFindings = async () => {
    if (projectId)
      setFindings(await api<Finding[]>(`/projects/${projectId}/findings`));
  };
  const loadBoxes = async () => {
    if (projectId)
      setBoxes(
        await api<Databox[]>(
          `/projects/${projectId}/databoxes${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ""}`,
        ),
      );
  };
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        sessionToken = (await api<{ token: string }>("/session")).token;
        void api<Prompts>("/prompts")
          .then((p) => !cancelled && setPrompts(p))
          .catch(() => {});
        const items = await api<Project[]>("/projects");
        if (!cancelled) {
          setProjects(items);
          setProjectId(items[0]?.id || "");
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    setChatId("");
    setChat(null);
    setChats([]);
    setFindings([]);
    setStreams({});
    if (!projectId) return;
    let cancelled = false;
    void attempt(async () => {
      const [items, records] = await Promise.all([
        api<Chat[]>(`/projects/${projectId}/chats`),
        api<Finding[]>(`/projects/${projectId}/findings`),
      ]);
      if (!cancelled) {
        setChats(items);
        setChatId(items[0]?.id || "");
        setFindings(records);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  useEffect(() => {
    setStreams({});
    setChat(null);
    if (!chatId) return;
    let cancelled = false;
    void attempt(async () => {
      const item = await api<Chat>(`/chats/${chatId}`);
      if (!cancelled) setChat(item);
    });
    const events = new EventSource(`/api/chats/${chatId}/events`);
    events.onmessage = (event) => {
      if (cancelled) return;
      try {
        const data = JSON.parse(event.data);
        if (data.type === "delta")
          setStreams((current) => ({
            ...current,
            [data.agentId || "principal"]:
              (current[data.agentId || "principal"] || "") + data.text,
          }));
        if (data.type === "message") {
          if (data.message?.role === "assistant")
            setStreams((current) => {
              const next = { ...current };
              delete next[data.message.agentId || "principal"];
              return next;
            });
          void attempt(() => loadChat(chatId));
        }
        if (data.type === "status") {
          setChat((current) =>
            current
              ? {
                  ...current,
                  status: data.status,
                  active: data.status === "running",
                }
              : current,
          );
          if (data.status !== "running") {
            setStreams({});
            void attempt(() => loadChat(chatId));
          }
        }
        if (data.type === "usage")
          setChat((current) =>
            current
              ? {
                  ...current,
                  contextTokens: data.contextTokens,
                  contextWindow: data.contextWindow,
                }
              : current,
          );
        if (data.type === "refresh") {
          void attempt(async () => {
            await Promise.all([loadFindings(), loadBoxes()]);
          });
        }
      } catch {
        setError("Não foi possível ler uma atualização do agente.");
      }
    };
    return () => {
      cancelled = true;
      events.close();
    };
  }, [chatId]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat?.messages?.length, streams]);
  useEffect(() => {
    if (modal === "boxes") void attempt(loadBoxes);
  }, [modal, chatId, projectId]);
  const newChat = async () => {
    const item = await api<Chat>(`/projects/${projectId}/chats`, "POST", {
      title: `Investigação ${chats.length + 1}`,
    });
    setChats((current) => [...current, item]);
    setChatId(item.id);
    setTab("chat");
    return item.id;
  };
  const createChat = () =>
    attempt(async () => {
      if (projectId) await newChat();
    });
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() || !projectId || busy) return;
    const content = draft;
    setBusy(true);
    await attempt(async () => {
      const targetChatId = chatId || (await newChat());
      await api(`/chats/${targetChatId}/messages`, "POST", { content });
      setDraft("");
      await loadChat(targetChatId);
    });
    setBusy(false);
  };
  const insertPrompt = (text: string) => {
    if (!text) return;
    setDraft((current) => (current.trim() ? current.trimEnd() + "\n\n" + text : text));
    requestAnimationFrame(() => {
      const el = composerInput.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  const removeMessage = (id: string) =>
    attempt(async () => {
      if (!chatId || !confirm("Excluir esta mensagem do histórico do chat?"))
        return;
      await api(`/chats/${chatId}/messages/${id}`, "DELETE");
      await loadChat(chatId);
    });
  const removeChat = (item: Chat) =>
    attempt(async () => {
      if (
        !confirm(
          `Excluir o chat “${item.title}”? O histórico e os arquivos do sandbox serão removidos.`,
        )
      )
        return;
      await api(`/chats/${item.id}`, "DELETE");
      setChats((current) => current.filter((c) => c.id !== item.id));
      if (chatId === item.id)
        setChatId(chats.find((c) => c.id !== item.id)?.id || "");
    });
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="DeepCheck início">
          <span className="brand-mark">
            D<span>↗</span>
          </span>
          <span>
            DeepCheck<small>SEGURANÇA EM CONTEXTO</small>
          </span>
        </a>
        <div className="sidebar-section">
          <span className="eyebrow">ESPAÇO DE TRABALHO</span>
          <button
            className="icon-button"
            aria-label="Criar projeto"
            onClick={() => {
              setNewName("");
              setModal("project");
            }}
          >
            +
          </button>
        </div>
        <div className="project-list">
          {projects.map((p) => (
            <div
              className={`project-row ${p.id === projectId ? "selected" : ""}`}
              key={p.id}
            >
              <button
                className="project-button"
                onClick={() => setProjectId(p.id)}
              >
                <span className="folder-icon">◇</span>
                <span>{p.name}</span>
              </button>
              {p.id === projectId && (
                <button
                  className="icon-button"
                  title="Configurações do projeto"
                  aria-label={`Configurações de ${p.name}`}
                  onClick={() => setModal("settings")}
                >
                  ⚙
                </button>
              )}
            </div>
          ))}
        </div>
        {project && (
          <>
            <div className="sidebar-section chat-heading">
              <span className="eyebrow">CHATS DO PROJETO</span>
              <button
                className="icon-button"
                aria-label="Novo chat"
                onClick={createChat}
              >
                +
              </button>
            </div>
            <div className="chat-list">
              {chats.map((item) => (
                <div
                  key={item.id}
                  className={`chat-row ${chatId === item.id ? "selected" : ""}`}
                >
                  <button
                    onClick={() => {
                      setChatId(item.id);
                      setTab("chat");
                    }}
                  >
                    <span>◌</span>
                    {item.title}
                  </button>
                  <button
                    className="delete-chat"
                    aria-label={`Excluir ${item.title}`}
                    onClick={() => removeChat(item)}
                  >
                    ×
                  </button>
                </div>
              ))}
              {!chats.length && (
                <p className="sidebar-hint">
                  Crie um chat para começar uma investigação.
                </p>
              )}
            </div>
            <button
              className="sidebar-action"
              onClick={() => {
                setBox(null);
                setModal("boxes");
              }}
            >
              ▤ <span>Caixas de dados</span>
              <span>↗</span>
            </button>
          </>
        )}
        <div className="sidebar-footer">
          <span className="local-dot" />
          <span>
            Ambiente local<small>Seus dados ficam nesta máquina</small>
          </span>
          <span className="version">V2</span>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">
            Projetos <span>/</span>{" "}
            <strong>{project?.name || "Seu espaço de trabalho"}</strong>
          </div>
          <div className="topbar-actions">
            <span className="local-label">
              <span className="local-dot" />
              Local
            </span>
            {project && (
              <button
                className="quiet-button"
                onClick={() => setModal("settings")}
              >
                ⚙ <span>Configurações</span>
              </button>
            )}
          </div>
        </header>
        {error && (
          <div role="alert" className="error-banner">
            <span>{error}</span>
            <button aria-label="Dispensar erro" onClick={() => setError("")}>
              ×
            </button>
          </div>
        )}
        {!project ? (
          <div className="welcome">
            <span className="welcome-icon">◇</span>
            <p className="eyebrow">DEEPCheck / INVESTIGAÇÃO DE SEGURANÇA</p>
            <h1>
              Entenda a superfície.
              <br />
              <span>Investigue com contexto.</span>
            </h1>
            <p>
              Organize seus alvos, teste hipóteses e transforme evidências em
              achados com um agente de IA.
            </p>
            <button
              className="primary"
              disabled={loading}
              onClick={() => setModal("project")}
            >
              {loading ? "Carregando…" : "+ Criar primeiro projeto"}
            </button>
            <div className="welcome-steps">
              <span>
                01 <strong>Defina o escopo</strong>
              </span>
              <span>
                02 <strong>Converse com o agente</strong>
              </span>
              <span>
                03 <strong>Registre evidências</strong>
              </span>
            </div>
          </div>
        ) : (
          <>
            <div className="page-heading">
              <div>
                <p className="eyebrow">INVESTIGAÇÃO DO PROJETO</p>
                <h1>{project.name}</h1>
              </div>
              <span className="scope-count">
                ◇ {project.urls.length}{" "}
                {project.urls.length === 1 ? "URL no escopo" : "URLs no escopo"}
              </span>
            </div>
            <nav className="tabs" aria-label="Abas principais">
              <button
                className={tab === "chat" ? "active" : ""}
                onClick={() => setTab("chat")}
              >
                ◌ <span>Chat</span>
              </button>
              <button
                className={tab === "findings" ? "active" : ""}
                onClick={() => {
                  setTab("findings");
                  void attempt(loadFindings);
                }}
              >
                ▦ <span>Achados</span>
                <span className="count">{findings.length}</span>
              </button>
              <span className="tab-spacer" />
              {tab === "chat" && (
                <span className="model-label">
                  {project.model || "Configure o modelo"}
                </span>
              )}
            </nav>
            {tab === "chat" ? (
              <section className="chat-panel">
                <div className="chat-toolbar">
                  <div>
                    <strong>{chat?.title || "Nova investigação"}</strong>
                    <span className={`run-status ${active ? "running" : ""}`}>
                      {active
                        ? "● Agente trabalhando"
                        : chat?.status === "interrupted"
                          ? "Interrompido"
                          : "Pronto para conversar"}
                    </span>
                  </div>
                  {!chatId && (
                    <button className="quiet-button" onClick={createChat}>
                      + Novo chat
                    </button>
                  )}
                </div>
                <div className="messages">
                  {!chat?.messages?.length && !Object.keys(streams).length ? (
                    <div className="chat-empty">
                      <span className="agent-symbol">✳</span>
                      <h2>Por onde vamos começar?</h2>
                      <p>
                        Peça ao agente para mapear seu alvo ou investigar uma
                        hipótese. As ações e evidências aparecem nesta conversa.
                      </p>
                      <div className="suggestions">
                        {[
                          "Mapeie as rotas e os pontos de entrada do alvo.",
                          "Investigue uma hipótese e registre as evidências.",
                          "Gere um relatório dos achados deste projeto.",
                        ].map((s, i) => (
                          <button
                            key={s}
                            onClick={() => {
                              setDraft(s);
                              if (!chatId) void createChat();
                            }}
                          >
                            <span>0{i + 1}</span>
                            {s}
                            <b>↗</b>
                          </button>
                        ))}
                      </div>
                      {project.authMode !== "chatgpt" &&
                        !(project.authMode === "openrouter"
                          ? project.hasOpenrouterApiKey
                          : project.authMode === "compatible"
                            ? project.hasCompatibleBaseUrl
                            : project.hasApiKey) && (
                          <button
                            className="setup-hint"
                            onClick={() => setModal("settings")}
                          >
                            Configure a credencial do provedor para iniciar →
                          </button>
                        )}
                    </div>
                  ) : (
                    <>
                      {buildTimeline(chat?.messages || []).map((item) =>
                        item.kind === "tools" ? (
                          <ToolGroup
                            key={"tools-" + item.key}
                            item={item}
                            onDelete={removeMessage}
                            canDelete={!active}
                          />
                        ) : (
                          <article
                            key={item.message.id}
                            className={`message ${item.message.role}`}
                          >
                            <div className="message-avatar">
                              {item.message.role === "user"
                                ? "U"
                                : item.message.role === "assistant"
                                  ? "✳"
                                  : "!"}
                            </div>
                            <div className="message-body">
                              <div className="message-meta">
                                <strong>
                                  {item.message.role === "user"
                                    ? "Você"
                                    : item.message.role === "assistant"
                                      ? "DeepCheck"
                                      : "Sistema"}
                                </strong>
                                {item.message.agentId &&
                                  item.message.agentId !== "main" && (
                                    <span>{item.message.agentId}</span>
                                  )}
                                <time>
                                  {new Date(
                                    item.message.createdAt,
                                  ).toLocaleTimeString("pt-BR", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </time>
                                <DeleteButton
                                  onClick={() => void removeMessage(item.message.id)}
                                  disabled={active}
                                />
                              </div>
                              {item.message.role === "assistant" ? (
                                <MarkdownContent content={item.message.content} />
                              ) : (
                                <PlainContent content={item.message.content} />
                              )}
                            </div>
                          </article>
                        ),
                      )}
                      {Object.entries(streams).map(([agentId, text]) => (
                        <article key={agentId} className="message assistant">
                          <div className="message-avatar">✳</div>
                          <div className="message-body">
                            <div className="message-meta">
                              <strong>DeepCheck</strong>
                              <span>{agentId} · Respondendo…</span>
                            </div>
                            <MarkdownContent content={text} />
                          </div>
                        </article>
                      ))}
                    </>
                  )}
                  <div ref={bottom} />
                </div>
                <form
                  className={`composer ${expanded ? "expanded" : ""}`}
                  onSubmit={send}
                >
                  {prompts && (
                    <div className="composer-prompts">
                      {promptButtons.map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className="prompt-chip"
                          disabled={!projectId || !prompts[key]}
                          title={`Inserir o prompt de ${label.toLowerCase()} na caixa de mensagem`}
                          onClick={() => insertPrompt(prompts[key])}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  <textarea
                    ref={composerInput}
                    aria-label="Mensagem para o agente"
                    placeholder={
                      active
                        ? "Envie uma orientação durante a investigação…"
                        : "Descreva o que você quer investigar…"
                    }
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (projectId && !busy && draft.trim())
                          e.currentTarget.form?.requestSubmit();
                      }
                    }}
                    disabled={!projectId}
                  />
                  <div className="composer-footer">
                    <span>
                      ↵ Enviar <span className="separator">·</span> Shift +
                      Enter para nova linha
                    </span>
                    <div>
                      <ContextMeter
                        tokens={chat?.contextTokens}
                        window={chat?.contextWindow}
                      />
                      <button
                        type="button"
                        className="expand-button"
                        aria-pressed={expanded}
                        aria-label={expanded ? "Reduzir caixa de mensagem" : "Expandir caixa de mensagem"}
                        title={expanded ? "Reduzir" : "Expandir"}
                        onClick={() => setExpanded(!expanded)}
                      >
                        {expanded ? "⤡" : "⤢"}
                      </button>
                      {active && (
                        <button
                          className="stop-button"
                          type="button"
                          onClick={() =>
                            void attempt(async () => {
                              await api(`/chats/${chatId}/stop`, "POST", {});
                              await loadChat(chatId);
                            })
                          }
                        >
                          ■ Interromper
                        </button>
                      )}
                      <button
                        className="send-button"
                        disabled={!projectId || !draft.trim() || busy}
                        aria-label="Enviar mensagem"
                        type="submit"
                      >
                        {busy ? "…" : "↑"}
                      </button>
                    </div>
                  </div>
                </form>
                <p className="chat-footnote">
                  Revise os resultados e as evidências. A classificação “Seguro”
                  se refere apenas ao teste realizado.
                </p>
              </section>
            ) : (
              <section className="findings-panel">
                <div className="findings-toolbar">
                  <div>
                    <h2>Achados do projeto</h2>
                    <p>
                      Hipóteses, verificações e vulnerabilidades em um só lugar.
                    </p>
                  </div>
                  <button
                    className="primary"
                    onClick={() =>
                      setFinding({
                        id: "",
                        title: "",
                        url: "",
                        type: "",
                        description: "",
                        tag: "Investigar",
                        evidenceIds: [],
                        severity: "",
                        recommendation: "",
                      })
                    }
                  >
                    + Novo achado
                  </button>
                </div>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Título / local</th>
                        <th>Tag</th>
                        <th>Tipo</th>
                        <th>Severidade</th>
                        <th>Evidências</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {findings.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <button
                              className="finding-title"
                              onClick={() => setFinding(item)}
                            >
                              {item.title}
                            </button>
                            <small>{item.url || "Local não informado"}</small>
                          </td>
                          <td>
                            <select
                              aria-label={`Tag de ${item.title}`}
                              className={`tag-select tag-${item.tag === "Vulnerável" ? "danger" : item.tag === "Seguro" ? "safe" : "pending"}`}
                              value={item.tag}
                              onChange={(e) =>
                                void attempt(async () => {
                                  await api(
                                    `/projects/${projectId}/findings/${item.id}`,
                                    "PATCH",
                                    { ...item, tag: e.target.value },
                                  );
                                  await loadFindings();
                                })
                              }
                            >
                              {["Investigar", "Seguro", "Vulnerável"].map(
                                (tag) => (
                                  <option key={tag}>{tag}</option>
                                ),
                              )}
                            </select>
                          </td>
                          <td>{item.type || "—"}</td>
                          <td>{item.severity || "—"}</td>
                          <td>
                            {item.evidenceIds.map((id, i) => (
                              <button
                                key={id}
                                className="quiet-button"
                                onClick={() =>
                                  void attempt(async () => {
                                    setEvidence(
                                      await api(
                                        `/projects/${projectId}/evidence/${id}`,
                                      ),
                                    );
                                  })
                                }
                              >
                                Evidência {i + 1} ↗
                              </button>
                            ))}
                            {!item.evidenceIds.length && "0 registros"}
                          </td>
                          <td>
                            <button
                              className="quiet-button"
                              onClick={() => setFinding(item)}
                            >
                              Editar ↗
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!findings.length && (
                    <div className="empty-findings">
                      <span>▦</span>
                      <h3>As evidências começam uma boa investigação.</h3>
                      <p>
                        Os achados registrados pelo agente ou por você
                        aparecerão aqui.
                      </p>
                    </div>
                  )}
                </div>
                <p className="table-note">
                  Investigar: hipótese em aberto. Seguro: teste específico sem
                  vulnerabilidade identificada. Vulnerável: teste sustentado por
                  evidências.
                </p>
              </section>
            )}
          </>
        )}
      </main>
      {evidence !== null && (
        <Modal title="Evidência registrada" onClose={() => setEvidence(null)}>
          {typeof evidence === "object" &&
            evidence !== null &&
            "imageUrl" in evidence &&
            typeof evidence.imageUrl === "string" &&
            evidence.imageUrl.startsWith("/api/projects/") && (
              <img
                src={evidence.imageUrl}
                alt="Captura registrada"
                style={{ maxWidth: "100%" }}
              />
            )}
          {typeof evidence === "object" &&
            evidence !== null &&
            "screenshot" in evidence &&
            evidence.screenshot !== null &&
            typeof evidence.screenshot === "object" &&
            "url" in evidence.screenshot &&
            typeof evidence.screenshot.url === "string" &&
            evidence.screenshot.url.startsWith("/api/projects/") && (
              <a
                href={evidence.screenshot.url}
                target="_blank"
                rel="noreferrer"
              >
                Abrir captura
              </a>
            )}

          <pre
            style={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontSize: 12,
              lineHeight: 1.7,
            }}
          >
            {JSON.stringify(evidence, null, 2)}
          </pre>
        </Modal>
      )}
      {modal === "project" && (
        <Modal title="Criar projeto" onClose={() => setModal(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void attempt(async () => {
                const p = await api<Project>("/projects", "POST", {
                  name: newName.trim(),
                });
                await loadProjects();
                setProjectId(p.id);
                setModal("settings");
              });
            }}
          >
            <label>
              Nome do projeto
              <input
                required
                maxLength={200}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ex.: Aplicação de desenvolvimento"
              />
            </label>
            <p className="field-hint">
              Depois, defina as URLs permitidas e configure seu modelo.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="quiet-button"
                onClick={() => setModal(null)}
              >
                Cancelar
              </button>
              <button className="primary" disabled={!newName.trim()}>
                Criar projeto
              </button>
            </div>
          </form>
        </Modal>
      )}
      {modal === "settings" && project && (
        <Settings
          project={project}
          onClose={() => setModal(null)}
          onSave={(data) =>
            attempt(async () => {
              await api(`/projects/${project.id}`, "PATCH", data);
              await loadProjects();
              setModal(null);
            })
          }
          onDelete={() =>
            void attempt(async () => {
              if (!confirm(`Excluir o projeto “${project.name}” e seus dados?`))
                return;
              await api(`/projects/${project.id}`, "DELETE");
              const items = await loadProjects();
              setProjectId(items[0]?.id || "");
              setModal(null);
            })
          }
        />
      )}
      {modal === "boxes" && (
        <Modal
          title="Caixas de dados"
          onClose={() => {
            setModal(null);
            setBox(null);
          }}
        >
          <p className="field-hint">
            Contexto editável para o agente. Caixas globais são compartilhadas
            entre os chats deste projeto.
          </p>
          <div className="box-list">
            {boxes.map((item) => (
              <button
                className={box?.id === item.id ? "selected" : ""}
                key={item.id}
                onClick={() => setBox({ ...item })}
              >
                <strong>{item.nome}</strong>
                <span>{item.global ? "Projeto inteiro" : "Este chat"}</span>
              </button>
            ))}
          </div>
          <button
            className="quiet-button"
            onClick={() =>
              setBox({
                id: "",
                nome: "",
                global: !chatId,
                texto: "",
                chatId: chatId || undefined,
              })
            }
          >
            + Nova caixa
          </button>
          {box && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void attempt(async () => {
                  await api(
                    `/projects/${projectId}/databoxes${box.id ? `/${box.id}` : ""}${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ""}`,
                    box.id ? "PATCH" : "POST",
                    {
                      nome: box.nome,
                      texto: box.texto,
                      global: box.global,
                      chatId: box.global ? undefined : chatId,
                    },
                  );
                  await loadBoxes();
                  setBox(null);
                });
              }}
            >
              <label>
                Nome
                <input
                  required
                  value={box.nome}
                  onChange={(e) => setBox({ ...box, nome: e.target.value })}
                />
              </label>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={box.global}
                  disabled={!chatId}
                  onChange={(e) => setBox({ ...box, global: e.target.checked })}
                />
                Compartilhar com todos os chats do projeto
              </label>
              <label>
                Texto
                <textarea
                  rows={7}
                  value={box.texto}
                  onChange={(e) => setBox({ ...box, texto: e.target.value })}
                />
              </label>
              <div className="modal-actions">
                {box.id && (
                  <button
                    type="button"
                    className="danger-button"
                    onClick={() =>
                      void attempt(async () => {
                        await api(
                          `/projects/${projectId}/databoxes/${box.id}`,
                          "DELETE",
                        );
                        await loadBoxes();
                        setBox(null);
                      })
                    }
                  >
                    Excluir caixa
                  </button>
                )}
                <button className="primary">Salvar caixa</button>
              </div>
            </form>
          )}
        </Modal>
      )}
      {finding && (
        <FindingEditor
          finding={finding}
          onClose={() => setFinding(null)}
          onSave={(data) =>
            attempt(async () => {
              await api(
                `/projects/${projectId}/findings${data.id ? `/${data.id}` : ""}`,
                data.id ? "PATCH" : "POST",
                data,
              );
              await loadFindings();
              setFinding(null);
            })
          }
          onDelete={() =>
            void attempt(async () => {
              if (!confirm("Excluir este achado?")) return;
              await api(
                `/projects/${projectId}/findings/${finding.id}`,
                "DELETE",
              );
              await loadFindings();
              setFinding(null);
            })
          }
        />
      )}
    </div>
  );
}

function Settings({
  project,
  onClose,
  onSave,
  onDelete,
}: {
  project: Project;
  onClose: () => void;
  onSave: (data: unknown) => Promise<void>;
  onDelete: () => void;
}) {
  const [name, setName] = useState(project.name),
    [urls, setUrls] = useState(project.urls.join("\n")),
    [prompt, setPrompt] = useState(project.prompt),
    [model, setModel] = useState(project.model),
    [reasoningEffort, setReasoningEffort] = useState(
      project.reasoningEffort || "auto",
    ),
    [key, setKey] = useState(""),
    [routerKey, setRouterKey] = useState(""),
    [routerProvider, setRouterProvider] = useState(
      project.openrouterProvider || "",
    ),
    [compatibleUrl, setCompatibleUrl] = useState(
      project.compatibleBaseUrl || "",
    ),
    [compatibleKey, setCompatibleKey] = useState(""),
    [compatibleApi, setCompatibleApi] = useState<"chat" | "responses">(
      project.compatibleApi || "chat",
    ),
    [compatibleModels, setCompatibleModels] = useState<string[]>([]),
    [compatibleStatus, setCompatibleStatus] = useState(""),
    [saving, setSaving] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>(
    project.authMode || "api_key",
  );
  const loadCompatibleModels = async () => {
    setCompatibleStatus("Consultando modelos…");
    try {
      const list = await api<{ id: string }[]>("/compatible/models", "POST", {
        projectId: project.id,
        ...(compatibleUrl.trim() ? { baseUrl: compatibleUrl.trim() } : {}),
        ...(compatibleKey ? { apiKey: compatibleKey } : {}),
      });
      setCompatibleModels(list.map((m) => m.id));
      setCompatibleStatus(
        list.length
          ? `${list.length} modelo(s) encontrado(s).`
          : "O servidor não listou modelos; informe o ID manualmente.",
      );
    } catch (e) {
      setCompatibleModels([]);
      setCompatibleStatus(
        e instanceof Error ? e.message : "Não foi possível listar modelos.",
      );
    }
  };
  const [connection, setConnection] = useState<{
    connected: boolean;
    email?: string;
    planEnabled?: boolean;
    error?: string;
  } | null>(null);
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  const [connectionError, setConnectionError] = useState(""),
    [loginUrl, setLoginUrl] = useState(""),
    [connecting, setConnecting] = useState(false),
    [loadingModels, setLoadingModels] = useState(false);
  useEffect(() => {
    if (authMode !== "chatgpt") return;
    let cancelled = false,
      requesting = false,
      wasConnected = false;
    const refresh = async () => {
      if (requesting) return;
      requesting = true;
      try {
        const status = await api<{
          connected: boolean;
          email?: string;
          planEnabled?: boolean;
          error?: string;
        }>("/chatgpt/status");
        if (cancelled) return;
        setConnection(status);
        if (status.connected && !wasConnected) {
          setLoginUrl("");
          setConnecting(false);
          setLoadingModels(true);
          try {
            const catalog =
              await api<{ id: string; name: string }[]>("/chatgpt/models");
            if (!cancelled) {
              setModels(catalog);
              setConnectionError("");
            }
          } catch (e) {
            if (!cancelled)
              setConnectionError(
                e instanceof Error
                  ? e.message
                  : "Não foi possível carregar os modelos.",
              );
          } finally {
            if (!cancelled) setLoadingModels(false);
          }
        }
        if (!status.connected) setModels([]);
        wasConnected = status.connected;
      } catch (e) {
        if (!cancelled)
          setConnectionError(
            e instanceof Error
              ? e.message
              : "Não foi possível consultar a conexão.",
          );
      } finally {
        requesting = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [authMode]);
  const login = async () => {
    const popup = window.open(
      "about:blank",
      "_blank",
      "popup,width=520,height=720",
    );
    if (popup) popup.opener = null;
    setConnecting(true);
    setConnectionError("");
    setLoginUrl("");
    try {
      const { url } = await api<{ url: string }>("/chatgpt/login", "POST", {});
      if (new URL(url).protocol !== "https:")
        throw new Error("A página de login recebida não usa HTTPS.");
      setLoginUrl(url);
      if (popup) popup.location.href = url;
    } catch (e) {
      popup?.close();
      setConnecting(false);
      setConnectionError(
        e instanceof Error ? e.message : "Não foi possível iniciar o login.",
      );
    }
  };
  const disconnect = async () => {
    setConnectionError("");
    try {
      await api("/chatgpt/connection", "DELETE");
      setConnection({ connected: false });
      setModels([]);
      setLoginUrl("");
      setConnecting(false);
    } catch (e) {
      setConnectionError(
        e instanceof Error ? e.message : "Não foi possível desconectar.",
      );
    }
  };
  const refreshModels = async () => {
    setLoadingModels(true);
    setConnectionError("");
    try {
      setModels(await api<{ id: string; name: string }[]>("/chatgpt/models"));
    } catch (e) {
      setConnectionError(
        e instanceof Error
          ? e.message
          : "Não foi possível carregar os modelos.",
      );
    } finally {
      setLoadingModels(false);
    }
  };
  return (
    <Modal title="Configurações do projeto" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          await onSave({
            name,
            urls: urls
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
            prompt,
            model,
            reasoningEffort,
            authMode,
            ...(authMode === "openrouter"
              ? { openrouterProvider: routerProvider.trim() }
              : {}),
            ...(authMode === "api_key" && key ? { apiKey: key } : {}),
            ...(authMode === "openrouter" && routerKey
              ? { openrouterApiKey: routerKey }
              : {}),
            ...(authMode === "compatible"
              ? {
                  compatibleBaseUrl: compatibleUrl.trim(),
                  compatibleApi,
                  ...(compatibleKey ? { compatibleApiKey: compatibleKey } : {}),
                }
              : {}),
          });
          setSaving(false);
        }}
      >
        <label>
          Nome
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          URLs permitidas
          <textarea
            rows={3}
            placeholder="http://localhost:3002"
            value={urls}
            onChange={(e) => setUrls(e.target.value)}
          />
        </label>
        <p className="field-hint">
          Uma URL por linha. Um caminho inclui seus descendentes. Sem esquema,
          será usado HTTPS.
        </p>
        <label>
          Forma de acesso
          <select
            value={authMode}
            onChange={(e) =>
              setAuthMode(e.target.value as AuthMode)
            }
          >
            <option value="api_key">Chave da API OpenAI</option>
            <option value="openrouter">Chave da API OpenRouter</option>
            <option value="chatgpt">Conta ChatGPT</option>
            <option value="compatible">
              API compatível com OpenAI (local ou externa)
            </option>
          </select>
        </label>
        {authMode === "compatible" && (
          <>
            <label>
              URL base da API
              <input
                required={!project.hasCompatibleBaseUrl}
                value={compatibleUrl}
                placeholder="http://localhost:11434/v1"
                onChange={(e) => setCompatibleUrl(e.target.value)}
              />
              <span className="field-hint">
                Endereço que termina em /v1 de qualquer servidor compatível
                (Ollama, LM Studio, llama.cpp, vLLM, LocalAI, provedores
                externos). O servidor DeepCheck precisa alcançá-lo.
              </span>
            </label>
            <label>
              Protocolo
              <select
                value={compatibleApi}
                onChange={(e) =>
                  setCompatibleApi(e.target.value as "chat" | "responses")
                }
              >
                <option value="chat">Chat Completions (/chat/completions)</option>
                <option value="responses">Responses (/responses)</option>
              </select>
              <span className="field-hint">
                Chat Completions funciona na maioria dos servidores. Use
                Responses apenas se o servidor implementar esse endpoint.
              </span>
            </label>
          </>
        )}
        {authMode === "chatgpt" && (
          <section
            className="chatgpt-connection"
            aria-label="Conexão com ChatGPT"
          >
            <div className="connection-heading">
              <strong>Conta ChatGPT</strong>
              <span
                className={
                  connection?.connected
                    ? "connection-connected"
                    : "connection-pending"
                }
              >
                {connection === null
                  ? "Consultando…"
                  : connection.connected
                    ? "Conectada"
                    : "Não conectada"}
              </span>
            </div>
            <p>
              A conexão é compartilhada por todos os projetos desta instalação.
              O uso está sujeito aos modelos disponíveis e aos limites do seu
              plano ChatGPT.
            </p>
            {connection?.connected ? (
              <>
                <p className="connection-account">
                  {connection.email || "Conta conectada nesta máquina"}
                </p>
                {connection.planEnabled === false && (
                  <p className="connection-warning">
                    Esta conta não tem um plano habilitado para este acesso.
                    Verifique sua assinatura no ChatGPT.
                  </p>
                )}
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() => void disconnect()}
                >
                  Desconectar conta desta instalação
                </button>
              </>
            ) : (
              <button
                type="button"
                className="chatgpt-login"
                onClick={() => void login()}
                disabled={connecting}
              >
                {" "}
                {connecting ? "Aguardando login…" : "Continue with ChatGPT"} ↗
              </button>
            )}
            {loginUrl && !connection?.connected && (
              <p className="login-help">
                Conclua a entrada na janela aberta.{" "}
                <a href={loginUrl} target="_blank" rel="noreferrer">
                  Abrir página de login
                </a>
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() => {
                    setConnecting(false);
                    setLoginUrl("");
                  }}
                >
                  Tentar novamente
                </button>
              </p>
            )}
            {(connectionError || connection?.error) && (
              <p role="alert" className="connection-warning">
                {connectionError || connection?.error}
              </p>
            )}
          </section>
        )}
        <div className="form-grid">
          <label>
            {authMode === "openrouter"
              ? "Modelo OpenRouter"
              : authMode === "compatible"
                ? "Modelo"
                : "Modelo OpenAI"}
            {authMode === "chatgpt" ? (
              <>
                <select
                  required
                  disabled={
                    !connection?.connected || loadingModels || !models.length
                  }
                  value={models.some((item) => item.id === model) ? model : ""}
                  onChange={(e) => setModel(e.target.value)}
                >
                  <option value="" disabled>
                    {loadingModels
                      ? "Carregando modelos…"
                      : models.length
                        ? "Selecione um modelo"
                        : "Conecte sua conta para carregar modelos"}
                  </option>
                  {models.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name || item.id}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="quiet-button refresh-models"
                  disabled={!connection?.connected || loadingModels}
                  onClick={() => void refreshModels()}
                >
                  ↻ Atualizar modelos
                </button>
              </>
            ) : (
              <>
                <input
                  required
                  value={model}
                  list={
                    authMode === "compatible" ? "compatible-models" : undefined
                  }
                  placeholder={
                    authMode === "openrouter"
                      ? "provedor/modelo (ex.: openai/gpt-4.1)"
                      : authMode === "compatible"
                        ? "ID do modelo no servidor"
                        : "ID do modelo OpenAI"
                  }
                  onChange={(e) => setModel(e.target.value)}
                />
                {authMode === "compatible" && (
                  <>
                    <datalist id="compatible-models">
                      {compatibleModels.map((id) => (
                        <option key={id} value={id} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      className="quiet-button refresh-models"
                      onClick={() => void loadCompatibleModels()}
                    >
                      ↻ Listar modelos do servidor
                    </button>
                    {compatibleStatus && (
                      <span className="field-hint">{compatibleStatus}</span>
                    )}
                  </>
                )}
              </>
            )}
          </label>
          {authMode !== "chatgpt" && (
            <label>
              {authMode === "openrouter"
                ? "Credencial OpenRouter"
                : authMode === "compatible"
                  ? "Chave da API (opcional)"
                  : "Credencial OpenAI"}
              <input
                type="password"
                autoComplete="off"
                value={
                  authMode === "openrouter"
                    ? routerKey
                    : authMode === "compatible"
                      ? compatibleKey
                      : key
                }
                placeholder={
                  (
                    authMode === "openrouter"
                      ? project.hasOpenrouterApiKey
                      : authMode === "compatible"
                        ? project.hasCompatibleApiKey
                        : project.hasApiKey
                  )
                    ? "Configurada · deixe vazio para manter"
                    : authMode === "compatible"
                      ? "Vazio se o servidor não exigir chave"
                      : "Cole sua chave de API"
                }
                onChange={(e) =>
                  authMode === "openrouter"
                    ? setRouterKey(e.target.value)
                    : authMode === "compatible"
                      ? setCompatibleKey(e.target.value)
                      : setKey(e.target.value)
                }
              />
            </label>
          )}
        </div>
        {authMode === "openrouter" && (
          <label>
            Provedor OpenRouter (opcional)
            <input
              value={routerProvider}
              placeholder="Ex.: relace/fp4"
              onChange={(e) => setRouterProvider(e.target.value)}
            />
            <span className="field-hint">
              Vazio usa o roteamento padrão. Preenchido usa somente esse
              provedor, sem fallback. Use o identificador exibido pela
              OpenRouter.
            </span>
          </label>
        )}
        <label>
          Esforço de raciocínio
          <select
            value={reasoningEffort}
            onChange={(e) => setReasoningEffort(e.target.value)}
          >
            <option value="auto">Padrão do modelo</option>
            <option value="none">Nenhum (none)</option>
            <option value="minimal">Mínimo (minimal)</option>
            <option value="low">Baixo (low)</option>
            <option value="medium">Médio (medium)</option>
            <option value="high">Alto (high)</option>
            <option value="xhigh">Muito alto (xhigh)</option>
            <option value="max">Máximo (max)</option>
          </select>
        </label>
        <p className="field-hint">
          Os níveis disponíveis dependem do modelo. Padrão do modelo usa a
          configuração do provedor. A seleção vale para o principal e os
          subagentes nas próximas investigações.
        </p>
        <label>
          Prompt global
          <textarea
            rows={5}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Contexto e orientações para todas as investigações deste projeto…"
          />
        </label>
        <div className="modal-actions">
          <button type="button" className="danger-button" onClick={onDelete}>
            Excluir projeto
          </button>
          <button type="button" className="quiet-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            className="primary"
            disabled={
              saving ||
              (authMode === "chatgpt" &&
                (!connection?.connected ||
                  !models.some((item) => item.id === model)))
            }
          >
            {saving ? "Salvando…" : "Salvar configurações"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function FindingEditor({
  finding,
  onClose,
  onSave,
  onDelete,
}: {
  finding: Finding;
  onClose: () => void;
  onSave: (data: Finding) => Promise<void>;
  onDelete: () => void;
}) {
  const [data, setData] = useState({ ...finding }),
    [saving, setSaving] = useState(false);
  const field = (name: keyof Finding, value: string) =>
    setData((current) => ({ ...current, [name]: value }));
  return (
    <Modal
      title={finding.id ? "Editar achado" : "Novo achado"}
      onClose={onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          await onSave(data);
          setSaving(false);
        }}
      >
        <label>
          Título
          <input
            required
            value={data.title}
            onChange={(e) => field("title", e.target.value)}
          />
        </label>
        <label>
          URL / local
          <input
            value={data.url}
            onChange={(e) => field("url", e.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            Tag
            <select
              value={data.tag}
              onChange={(e) => field("tag", e.target.value)}
            >
              {["Investigar", "Seguro", "Vulnerável"].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Tipo
            <input
              value={data.type}
              onChange={(e) => field("type", e.target.value)}
            />
          </label>
        </div>
        <label>
          Descrição / teste realizado
          <textarea
            required
            rows={3}
            value={data.description}
            onChange={(e) => field("description", e.target.value)}
          />
        </label>
        <label>
          Evidências (IDs separados por vírgula)
          <input
            value={data.evidenceIds.join(", ")}
            onChange={(e) =>
              setData({
                ...data,
                evidenceIds: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </label>
        <div className="form-grid">
          <label>
            Impacto / severidade
            <input
              value={data.severity}
              onChange={(e) => field("severity", e.target.value)}
            />
          </label>
          <label>
            Recomendação
            <input
              value={data.recommendation}
              onChange={(e) => field("recommendation", e.target.value)}
            />
          </label>
        </div>
        {data.origin && <p className="field-hint">Origem: {data.origin}</p>}
        <div className="modal-actions">
          {finding.id && (
            <button type="button" className="danger-button" onClick={onDelete}>
              Excluir achado
            </button>
          )}
          <button className="primary" disabled={saving}>
            {saving ? "Salvando…" : "Salvar achado"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
