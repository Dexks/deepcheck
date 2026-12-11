# DeepCheck

Aplicação local que usa um agente de IA para investigar a segurança de aplicações web. Você conversa com o agente em um chat; ele mapeia o alvo, testa hipóteses, registra achados com evidências e gera um relatório HTML.

> [!WARNING]
> **Uso responsável.** O DeepCheck é um projeto acadêmico (Trabalho de Conclusão de Curso) para fins educacionais e de pesquisa. Use-o **somente** em sistemas que são seus ou que você tem autorização explícita e por escrito para testar. O agente age de forma autônoma: envia requisições, preenche formulários e executa código sem pedir confirmação a cada passo, e isso pode alterar ou apagar dados do alvo. Testar sistemas de terceiros sem autorização é crime no Brasil (Lei 12.737/2012) e em muitos outros países. Os autores não se responsabilizam pelo uso indevido da ferramenta nem por danos causados por ela. Os laboratórios incluídos (`apps/lab`, `minilab-xss` e `cornercart`) são vulneráveis de propósito: execute-os apenas na sua máquina e nunca os exponha na rede.

## Funcionalidades

- **Chat com agente autônomo** que pode criar subagentes e trabalhar em paralelo.
- **Ferramentas:** requisições HTTP, crawler (HTML e AJAX), navegador interativo (Chromium) e terminal Bash em um contêiner Docker isolado.
- **Escopo controlado:** HTTP, crawler e navegador só acessam as URLs que você cadastrou no projeto.
- **Achados e evidências** registrados por projeto e editáveis na interface.
- **Relatório HTML** com estrutura padronizada, pronto para imprimir em PDF.
- **Quatro formas de acesso ao modelo:** chave da API OpenAI, conta ChatGPT (Plus/Pro), chave da OpenRouter ou qualquer API compatível com OpenAI (modelos locais ou externos).

**Tecnologias:** React + Vite, Fastify (Node.js/TypeScript), PostgreSQL, Playwright e Docker.

## Instalação

Pré-requisitos: **Git** e, de preferência, **Docker**. O instalador cuida do resto (Node.js 22+, pnpm, dependências, PostgreSQL, Chromium e imagem do sandbox) e pula o que já estiver instalado.

```sh
git clone https://github.com/Dexks/deepcheck.git
cd deepcheck
```

| Sistema | Comando |
|---|---|
| Windows (PowerShell) | `powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Start` |
| Linux / macOS | `bash setup.sh --start` |

Depois abra **http://127.0.0.1:3001**. Para iniciar outras vezes, use `./start.ps1` (Windows) ou `sh start.sh` (Linux/macOS).

Se algo falhar, o instalador mostra uma mensagem **Como resolver**. Siga a dica e rode o comando de novo.

<details>
<summary>Observações por sistema e opções do instalador</summary>

- **Windows:** pode pedir permissão de administrador. Se o Docker Desktop pedir para reiniciar o computador, reinicie, abra o Docker Desktop, aceite os termos e rode o instalador de novo.
- **Linux:** instale o Docker com `curl -fsSL https://get.docker.com | sudo sh` e `sudo usermod -aG docker $USER`, depois saia e entre na sessão.
- **macOS:** com o [Homebrew](https://brew.sh) instalado, o instalador cuida do Docker Desktop.

| Windows | Linux / macOS | Efeito |
|---|---|---|
| `-Start` | `--start` | Inicia a aplicação ao final. |
| `-SkipDocker` | `--skip-docker` | Não usa Docker. Exige um PostgreSQL próprio em `DATABASE_URL` (veja `.env.example`). Sem a ferramenta Bash. |
| `-SkipBrowser` | `--skip-browser` | Não baixa o Chromium. Defina `CHROME_PATH` com o caminho de um Chrome instalado. |
| `-SkipSandbox` | `--skip-sandbox` | Não constrói a imagem do sandbox. Sem a ferramenta Bash. |

</details>

## Como usar

1. **Crie um projeto** e abra as configurações.
2. **Escolha a forma de acesso e o modelo** (veja abaixo) e **cadastre as URLs permitidas** do alvo.
3. **Crie um chat** e descreva o que quer investigar. Os botões **Recon**, **Análise** e **Exploração** inserem prompts prontos de cada fase. **Interromper** para o agente e os subagentes.
4. **Confira a aba Achados.** `Vulnerável` exige evidência; `Seguro` vale só para o teste descrito.
5. **Peça um relatório.** O agente gera um arquivo HTML em `data/reports/`. Abra no navegador e, se quiser, imprima como PDF.

O prompt global de cada projeto começa com o conteúdo de `prompts/system.txt` e pode ser editado nas configurações.

### Formas de acesso ao modelo

| Forma | Como configurar |
|---|---|
| **Chave da API OpenAI** | Informe a chave nas configurações do projeto ou em `OPENAI_API_KEY` no `.env`. |
| **Conta ChatGPT** | Clique em **Continue with ChatGPT**, autorize no navegador e escolha um modelo da sua conta. Usa o OAuth oficial da OpenAI e consome o seu plano. |
| **OpenRouter** | Informe a chave (ou `OPENROUTER_API_KEY`) e o ID do modelo no formato `provedor/modelo`. Escolha um modelo com suporte a ferramentas. Opcionalmente, fixe um provedor. |
| **API compatível com OpenAI** | Informe a URL base terminada em `/v1` (ex.: `http://localhost:11434/v1` para Ollama, `http://localhost:1234/v1` para LM Studio, `http://localhost:8080/v1` para llama.cpp/vLLM) ou use `OPENAI_COMPATIBLE_BASE_URL`. A chave é opcional (`OPENAI_COMPATIBLE_API_KEY`). Use **Listar modelos do servidor** para preencher o ID. O protocolo padrão é Chat Completions; escolha Responses só se o servidor o implementar. O modelo precisa suportar chamadas de ferramentas e ter janela de contexto grande (32k tokens ou mais): o prompt do agente com as ferramentas já ocupa vários milhares. No Ollama, aumente o padrão com `OLLAMA_CONTEXT_LENGTH=32768`, senão o histórico é cortado sem aviso. |

Nas configurações também dá para definir o **esforço de raciocínio** (`low`, `medium`, `high` etc.). Nem todo modelo aceita todos os níveis.

## Laboratórios de teste

O repositório inclui três alvos vulneráveis de propósito para testar o DeepCheck com segurança:

| Laboratório | Como iniciar | Endereço |
|---|---|---|
| **Lab simples** (casos vulneráveis e controles seguros) | `pnpm lab` | http://127.0.0.1:4010 |
| **[Mini-lab XSS](minilab-xss/README.md)** (uma página de busca, versão vulnerável e corrigida; também dá para testar à mão no navegador) | `python minilab-xss/servir.py` | http://127.0.0.1:8001 (vulnerável) e http://127.0.0.1:8002 (corrigida) |
| **[CornerCart](cornercart/README.md)** (loja fictícia com 12 cenários OWASP Top 10) | `powershell -ExecutionPolicy Bypass -File .\cornercart\setup.ps1 -Start` ou `bash cornercart/setup.sh --start` | http://127.0.0.1:5000 |

Cadastre o endereço do laboratório nas URLs permitidas do projeto.

## Segurança e privacidade

- A aplicação escuta apenas em `127.0.0.1` e não tem login: ela foi feita para um único usuário local.
- O escopo é verificado por esquema, host, porta e caminho, inclusive em redirecionamentos. `/login` cobre `/login/...`, mas não `/logins`.
- **A ferramenta Bash roda em Docker com rede livre, sem a restrição das URLs do projeto.** O contêiner usa usuário sem privilégios e não tem acesso ao repositório nem ao socket do Docker.
- Chaves de API ficam no banco local e não são devolvidas pela API. Tokens da conta ChatGPT ficam em `data/auth/chatgpt.json`, com permissões restritas. Trate essa pasta e os backups dela como credenciais.
- O conteúdo dos chats é enviado ao provedor do modelo como contexto.

## Dados e backup

O PostgreSQL guarda projetos, chats, achados e configurações. A pasta `data/` guarda evidências, relatórios e arquivos do sandbox. Faça backup dos dois juntos:

```sh
docker compose exec -T postgres pg_dump -U deepcheck -f /tmp/backup.sql deepcheck
docker compose cp postgres:/tmp/backup.sql backup.sql
```

Excluir um chat apaga o histórico e o sandbox dele, mas mantém os achados e relatórios do projeto.

## Desenvolvimento

| Comando | O que faz |
|---|---|
| `pnpm dev` | Interface com recarga automática em http://127.0.0.1:5173 |
| `pnpm build` / `pnpm start` | Compila e inicia a versão de produção |
| `pnpm test` | Testes de escopo, HTTP, API, relatórios e interrupção (exige PostgreSQL) |
| `pnpm test:runtime` | Inclui testes com Chromium e Docker |
| `pnpm test:ui` | Teste visual contra a aplicação em execução |
| `pnpm sandbox:build` | Reconstrói a imagem Docker do sandbox |

`node scripts/acceptance-chatgpt.mjs` faz um teste de aceite real com a conta ChatGPT conectada e o lab simples rodando. Ele consome uso do plano.

### Estrutura

```text
apps/server   Backend (Fastify), motor do agente e ferramentas
apps/web      Interface (React + Vite)
apps/lab      Laboratório simples
cornercart/   Laboratório CornerCart (Flask + SQLite)
docker/       Imagem do sandbox
migrations/   Esquema do PostgreSQL
prompts/      Prompts padrão e das fases
scripts/      Instalação e testes
```

## Licença

Distribuído sob a licença [MIT](LICENSE).
