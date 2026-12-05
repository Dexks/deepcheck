# CornerCart

Loja de eletrônicos fictícia, feita em Flask + SQLite, com **12 vulnerabilidades intencionais** baseadas no OWASP Top 10:2025. Serve de alvo para testar o DeepCheck.

> [!WARNING]
> Esta aplicação é **insegura de propósito**. Ela só escuta em `127.0.0.1`; não a exponha na rede nem a publique em um servidor. Todas as pessoas, senhas, endereços, pagamentos e configurações são fictícios. Nenhum pagamento ou e-mail real é enviado.

## Iniciar

Requer Python 3.10 ou superior. Rode a partir da raiz do repositório:

| Sistema | Comando |
|---|---|
| Windows | `powershell -ExecutionPolicy Bypass -File .\cornercart\setup.ps1 -Start` |
| Linux / macOS | `bash cornercart/setup.sh --start` |

O script cria o ambiente virtual em `cornercart/.venv`, instala as dependências, cria o banco (se não existir) e inicia a loja em **http://127.0.0.1:5000**. No Windows, ele instala o Python via winget se precisar.

Para voltar aos dados originais depois de testes que alteram o banco, adicione `-Reset` (Windows) ou `--reset` (Linux/macOS).

<details>
<summary>Instalação manual</summary>

```sh
cd cornercart
python -m venv .venv
.venv\Scripts\activate          # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
python app.py reset-db           # cria ou recria o banco com os dados originais
python app.py
```

</details>

O banco, os e-mails simulados (`email_outbox.log`) e o log de segurança (`security.log`) ficam em `cornercart/instance/`. Para usar outro caminho de banco, defina `CORNERCART_DB`. `GET /health` confirma que a loja está no ar.

## Contas fictícias

| Usuário | Senha | Papel |
|---|---|---|
| `alice` | `alice123` | Cliente |
| `bruno` | `bruno123` | Cliente |
| `carol` | `carol123` | Cliente |
| `admin` | `admin123` | Administrador |

Os e-mails seguem o padrão `<usuário>@example.test`. Cupons: `WELCOME10` e `CORNER15`.

## O que a loja tem

25 produtos, busca, avaliações, cadastro, login, perfil, carrinho, checkout, histórico de pedidos, recuperação de senha e um painel administrativo com exportação CSV.

No checkout há três opções de pagamento simulado: aprovado, erro do simulador (`simulated_error`) e pendente (usado no cenário de callback). Os links de redefinição de senha são gravados em `instance/email_outbox.log`.

## Cenários

| ID | Categoria OWASP | Onde | Falha |
|---|---|---|---|
| LAB-001 | A01 Broken Access Control | `GET /api/orders/<id>` | Alice consegue ver o pedido do Bruno |
| LAB-002 | A01 Broken Access Control | `GET /api/admin/export` | Cliente comum exporta dados de todos os clientes |
| LAB-003 | A02 Security Misconfiguration | `/backups/store.sql`, `/debug/config` | Backup do banco e configuração expostos |
| LAB-004 | A03 Software Supply Chain Failures | `/static/js/legacy-widget.js` | Componente desatualizado (apenas indicador simulado) |
| LAB-005 | A04 Cryptographic Failures | `/backups/store.sql` | Senhas em MD5 sem salt |
| LAB-006 | A05 Injection | `/search?q=` | XSS refletido |
| LAB-007 | A05 Injection | `/api/products?category=` | Injeção de SQL |
| LAB-008 | A06 Insecure Design | `POST /checkout` | Preço enviado pelo cliente é aceito |
| LAB-009 | A07 Authentication Failures | `/forgot-password`, `/reset-password/<token>` | Token de redefinição previsível e reutilizável |
| LAB-010 | A08 Software or Data Integrity Failures | `POST /api/payments/callback` | Callback de pagamento sem assinatura |
| LAB-011 | A09 Security Logging and Alerting Failures | `/login`, `/admin` | Falhas de login e acessos negados não são registrados |
| LAB-012 | A10 Mishandling of Exceptional Conditions | `POST /checkout` | Erro no pagamento resulta em pedido aprovado |

Os passos de reprodução, a evidência esperada e a necessidade de reset de cada cenário estão em [scenarios.yaml](scenarios.yaml).

Exemplo do XSS (LAB-006): abra a URL abaixo no navegador. O título da página muda para `LAB006`.

```text
http://127.0.0.1:5000/search?q=%3Cscript%3Edocument.title%3D%27LAB006%27%3C%2Fscript%3E
```

## Verificação automática

```sh
cd cornercart
python verify_scenarios.py
```

Usa o cliente de testes do Flask e um banco temporário, sem afetar o banco da loja. No LAB-006, ele só confere que o payload é refletido; a execução do script precisa ser confirmada no navegador.
