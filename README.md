# ReloaderCapt Pro — Auto Reload, Page Monitor & Threat Intel OSINT

Extensão **Manifest V3** unificada para **Microsoft Edge** e **Google Chrome**, combinando recarregamento automático inteligente, monitoramento de páginas em tempo real (**Diff visual**, **tabelas dinâmicas**, **Shadow DOM**, **Regex**, **captura CSS/XPath**) e **Threat Intel OSINT** para investigação de IPs, blocos CIDR e intervalos direto no navegador.

---

## Principais Recursos

- **Modos de Recarregamento**
  - **Padrão (`normal`)**: recarregamento agendado com `chrome.alarms` + precisão no Service Worker.
  - **Agressivo (`aggressive`)**: ciclos rápidos com heartbeat de precisão para MV3.
  - **Stealth (`stealth`)**: consulta em segundo plano via `fetch` + `DOMParser` sem recarregar a aba visivelmente.
- **Monitoramento de Alterações (Page Monitor)**
  - **Qualquer alteração (`any_change`)** e **Tabela dinâmica (`table_change`)** com histórico de *Diff* (antes → depois).
  - **Condições avançadas**: `not_equals`, `greater_than`, `less_than` (números PT-BR/US e tempo), `regex_match` (com proteção contra ReDoS), `found`, `lost`, `color_change`, `color_or_word`, `color_and_word`, `tag_attr_change`, `cards_change` e `widget_signal`.
  - **Vigia em tempo real**: `MutationObserver` com suporte a **Shadow DOM** (ex.: ServiceNow Next Experience) e exclusão de seletores anti-ruído (`excludeSelector`).
- **Proteções e Controle**
  - Detecção automática de **Captcha / WAF / HTTP 429 e 503** com *cooldown* exponencial.
  - Pausa opcional durante atividade do usuário em campos editáveis.
  - Opção de *Auto-Click* com proteção anti-loop.
- **Alertas e Dashboard**
  - Widget flutuante na página com mini-preview, carrossel de alertas e áudio contínuo configurável.
  - **Dashboard completo** com visão em colunas e tabela, KPIs, histórico de alterações e backup/restauração.
  - Suporte a notificações do navegador e canais externos configuráveis pelo usuário (Webhook / SMS).
- **Threat Intel OSINT (Integrado)**
  - Aba dedicada ** Threat Intel** no popup e menu de contexto ao selecionar qualquer IPv4, IPv6, CIDR (`/29`) ou range na página.
  - **Console Threat Intel** (`threat-intel/console.html`) 100% local com cache, exportação CSV/JSON/PDF e múltiplas fontes públicas (Shodan InternetDB, RDAP, Geolocalização, StopForumSpam, AlienVault OTX, PTR) + suporte a chaves opcionais (VirusTotal, AbuseIPDB, GreyNoise, IBM X-Force) na página de opções.

---

## Atalhos de Teclado

| Atalho | Ação |
| --- | --- |
| `Alt + Shift + R` | Recarregar a aba atual imediatamente |
| `Alt + Shift + A` | Ativar ou desativar o Auto Reload na aba atual |

---

## Instalação Local (Desenvolvimento / Teste)

### Microsoft Edge
1. Acesse `edge://extensions/`.
2. Ative o **Modo de desenvolvedor** no menu lateral.
3. Clique em **Carregar sem pacote** (*Load unpacked*).
4. Selecione a pasta raiz deste repositório (`ReloaderCapt_v3.5.0`).

### Google Chrome
1. Acesse `chrome://extensions/`.
2. Ative o **Modo do desenvolvedor** no canto superior direito.
3. Clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione a pasta raiz deste repositório (`ReloaderCapt_v3.5.0`).

---

## Estrutura do Projeto

```text
ReloaderCapt_v3.5.0/
├── manifest.json          # Configuração Manifest V3 (permissões, comandos, service worker)
├── popup.html             # Interface rápida da extensão
├── dashboard.html         # Painel completo de monitores, alertas e histórico
├── css/                   # Estilos do popup, dashboard e widget flutuante
├── icons/                 # Ícones da extensão (16, 32, 48, 128 px)
├── threat-intel/          # Módulo Threat Intel OSINT (console, opções, engine, cache, ip_utils)
└── js/
    ├── background/        # Service Worker: relógio, abas, badge, notificações e menu de contexto
    ├── content/           # Content scripts: observer, regras, picker, captura, alertas e UI
    ├── dashboard/         # Renderização, KPIs, ações, backup e canais externos
    ├── popup/             # Estado, controles, áudio, watchlist e aba Threat Intel
    └── shared/            # Utilitários compartilhados, sanitização e helpers de storage
```

---

## Permissões e Privacidade

As permissões declaradas em `manifest.json` são usadas exclusivamente para o funcionamento local da extensão:

- `storage`: salvar configurações, monitores, presets e histórico localmente no navegador.
- `alarms`: manter agendamentos de recarregamento no Service Worker (Manifest V3).
- `tabs`, `activeTab`, `scripting`: identificar, recarregar e inspecionar as abas monitoradas pelo usuário.
- `notifications`: exibir alertas quando uma regra é disparada.
- `contextMenus`: adicionar a opção de botão direito para investigar IPs/ranges selecionados no Threat Intel Console.
- `http://*/*` e `https://*/*`: permitir que o usuário monitore qualquer URL escolhida e consulte fontes OSINT.

**Privacidade:** a extensão não coleta telemetria nem envia conteúdo de páginas para servidores próprios. Todos os dados permanecem no `chrome.storage.local` do navegador; envios externos ocorrem apenas se o usuário configurar explicitamente um Webhook ou canal de notificação.

---

## Compatibilidade

- **Manifest Version:** 3
- **Versão atual:** `3.5.0`
- **Navegadores:** Microsoft Edge e Google Chrome (`minimum_chrome_version: 102`)
