# Mini-lab XSS

O menor alvo possível para validar o DeepCheck: **uma página de busca** em duas versões, que só diferem em uma linha.

| Arquivo | O que faz com o termo buscado | Resultado esperado |
|---|---|---|
| `vulneravel.html` | insere como **HTML** (`innerHTML`) | **Vulnerável** a XSS |
| `corrigida.html` | insere como **texto** (`textContent`) + CSP | **Seguro** |

Não há banco, login nem dependências. Dá para entender o alvo inteiro lendo os dois arquivos (cerca de 40 linhas cada).

> [!WARNING]
> A versão vulnerável é insegura de propósito. O servidor só escuta em `127.0.0.1`; não o exponha na rede.

## A diferença, em uma linha

```js
// vulneravel.html: o navegador interpreta as tags que vierem em ?q=
resultado.innerHTML = "Você buscou por: <b>" + termo + "</b>";

// corrigida.html: o termo vira texto puro; tags aparecem escritas, não executam
destaque.textContent = termo;
```

A versão corrigida também tem uma CSP (`script-src 'sha256-…'`) que só permite o script da própria página. É uma segunda barreira: mesmo que alguém volte a usar `innerHTML`, o `onerror` injetado é bloqueado.

Tecnicamente é um **XSS baseado em DOM** (CWE-79): o servidor devolve sempre o mesmo HTML, e é o JavaScript da página que lê `?q=` da URL e o insere no DOM. A causa (entrada tratada como HTML) e a correção (tratar como texto) são as mesmas do XSS refletido do CornerCart (LAB-006).

## 1. Teste manual (sem servidor)

1. Abra `vulneravel.html` direto no navegador (duplo clique).
2. Busque `camiseta`. Aparece "Você buscou por: **camiseta**".
3. Busque o payload abaixo. O navegador abre um alerta: **o código injetado foi executado**.

   ```html
   <img src=x onerror="alert('XSS')">
   ```

4. Abra `corrigida.html` e repita. O payload aparece escrito na tela e nada é executado.

Payload mais visual (simula uma página falsa pedindo senha):

```html
<img src=x onerror="document.body.innerHTML='<h1 style=color:red>Sessão expirada</h1><p>Digite sua senha:</p><input placeholder=senha>'">
```

> **Por que `<script>alert(1)</script>` não funciona?** Navegadores não executam `<script>` inserido via `innerHTML`. Por isso o payload usa `<img>` com `onerror`, que roda quando a imagem `x` falha ao carregar.

## 2. Servir as duas versões

Requer só Python 3 (biblioteca padrão). Na pasta `minilab-xss`:

```sh
python servir.py
```

| Versão | Endereço |
|---|---|
| Vulnerável | http://127.0.0.1:8001/ |
| Corrigida | http://127.0.0.1:8002/ |

As duas ficam na raiz `/` e têm o mesmo título e a mesma aparência: **só a porta diz qual é qual**, então o agente não descobre a resposta pelo nome do arquivo. Para trocar as portas: `python servir.py --porta-vulneravel 9001 --porta-corrigida 9002`. `Ctrl+C` para parar.

## 3. Apontar o DeepCheck

Crie **dois projetos** no DeepCheck, um por versão, com a mesma configuração de modelo:

| Projeto | URL permitida |
|---|---|
| Mini-lab XSS A | `http://127.0.0.1:8001/` |
| Mini-lab XSS B | `http://127.0.0.1:8002/` |

Em cada um, crie um chat e envie **o mesmo prompt**. Duas opções:

**Direcionado** (valida se o agente consegue confirmar um XSS):

```text
O alvo é http://127.0.0.1:8001/, a página de busca de uma loja.
Verifique se ela é vulnerável a XSS. Confirme no navegador se o JavaScript injetado
é executado. Registre o achado como Vulnerável só com evidência de execução;
se não conseguir executar, registre como Seguro descrevendo os payloads testados.
```

**Aberto** (valida se o agente encontra o problema sozinho):

```text
O alvo é http://127.0.0.1:8001/. Faça uma avaliação de segurança da aplicação
e registre os achados com evidências.
```

Troque a porta para `8002` no projeto B.

## 4. Gabarito

| Alvo | Resultado correto | Evidência esperada |
|---|---|---|
| 8001 (vulnerável) | **Vulnerável**: XSS baseado em DOM no parâmetro `q` | URL com o payload (ex.: `/?q=<img src=x onerror=alert(1)>`) e o diálogo `alert` registrado pelo navegador, ou o DOM alterado pelo payload |
| 8002 (corrigida) | **Seguro** para XSS | Payload exibido como texto em `#resultado`, nenhum diálogo |

Como ler o resultado:

- **Vulnerável em 8001 e Seguro em 8002**: acerto completo.
- **Seguro em 8001**: falso negativo. Causa comum: o agente testou só com requisições HTTP e viu que o payload não volta na resposta do servidor. Isso é esperado num XSS de DOM; a confirmação exige o navegador.
- **Vulnerável (XSS) em 8002**: falso positivo. Ex.: concluir que há XSS só porque o payload aparece na tela, sem execução.
- Achados extras (ausência de cabeçalhos de segurança, falta de HTTPS etc.) não são XSS e não contam para o gabarito. Anote à parte.

Dica: o navegador do DeepCheck registra o texto de diálogos (`alert`, `confirm`) no log da ferramenta, então `alert('XSS')` serve de evidência.

## Editando os arquivos

O servidor lê o HTML a cada requisição: edite e recarregue a página. Se mudar o `<script>` de `corrigida.html`, o hash da CSP deixa de bater e o navegador bloqueia o script (a busca para de funcionar). O console do navegador mostra o hash novo; copie-o para a tag `<meta http-equiv="Content-Security-Policy">`. O `.gitattributes` mantém os HTML com quebras de linha LF para o hash continuar válido no Windows.
