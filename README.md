<p align="center">
  <img src="./docs/showcase/00-capa-rumo.jpg" alt="Capa do Rumo" width="100%" />
</p>

# Rumo

Aplicativo desktop para planejamento e otimização de rotas de entrega.

Organize motoristas, lojas, capacidades de carga e janelas de recebimento em uma matriz visual com cálculo de trajeto, estimativa de diesel, mapa interativo e otimização assistida por IA.

## Origem do projeto

Este projeto nasceu em **2019**, desenvolvido inicialmente em **Python** para a **Itiban Pescados**, uma distribuidora de alimentos perecíveis localizada em São Paulo (capital). Na operação diária, o sistema apoiava a distribuição de cerca de **20 toneladas de peixe por dia** para aproximadamente **150 lojas** em São Paulo e arredores.

Posteriormente, o aplicativo foi adaptado para **Tauri v2** (com Rust, TypeScript e SQLite local) e recebeu um **agente de IA** capaz de analisar distâncias reais, consumo de combustível, capacidade dos veículos, horários de recebimento das lojas e histórico dos motoristas para organizar e otimizar os itinerários automaticamente.

## Showcase

<p align="center">
  <img src="./docs/showcase/01-visao-geral-saving.jpg" alt="Visão Geral e Saving IA" width="49%" />
  <img src="./docs/showcase/02-matriz-rotas.jpg" alt="Matriz de Rotas" width="49%" />
</p>
<p align="center">
  <img src="./docs/showcase/03-otimizacao-regional-ia.jpg" alt="Otimização Regional e Critérios" width="49%" />
  <img src="./docs/showcase/04-mapa-interativo.jpg" alt="Mapa Interativo e Arraste" width="49%" />
</p>
<p align="center">
  <img src="./docs/showcase/05-assistente-ia-chat.jpg" alt="Assistente de IA Integrado" width="49%" />
  <img src="./docs/showcase/06-calendario-itinerarios.jpg" alt="Calendário de Itinerários" width="49%" />
</p>

## Recursos

- **Visão Geral & Saving IA**: dashboard centralizado com distância acumulada, custo de diesel, tonelagem, cobertura por região e comparativo de economia gerada pela otimização.
- **Matriz de rotas**: atribuição visual em grade ou cards por motorista com coluna fixa, controle de carga, horários de abertura e resumo diário em tempo real.
- **Otimização regional & IA**: agrupamento por corredores rodoviários, critérios centralizados (prioridade, nível de pensamento 1–5, horário de recebimento e coesão regional) com **Gemini & Groq IA** (fallback automático) e solver exato **Held-Karp**.
- **Mapa interativo**: rotas reais OSRM via **MapLibre GL**, camadas de fluxo/trânsito/semáforos, etiquetas de nome ao dar zoom e arraste direto de lojas do mapa para a tabela.
- **Assistente de IA integrado**: chat acoplado ao menu lateral com acesso completo ao estado e ações do aplicativo.
- **Calendário & cadastros**: histórico imutável de itinerários diários, gestão de lojas, motoristas e configurações em SQLite local.

## Stack

- **Desktop**: Tauri v2 (Rust)
- **Banco local**: SQLite (AppData)
- **Frontend**: TypeScript + Vite
- **Mapas e rotas**: MapLibre GL + OSRM + Nominatim / ViaCEP / Overpass
- **IA**: Google Gemini API + Groq API (fallback automático)

## Como rodar

### Pré-requisitos

- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://www.rust-lang.org/tools/install) (para rodar/compilar o app desktop Tauri)

### Instalação

```bash
npm install
```

### Variáveis de ambiente

Crie um arquivo `.env` na raiz do projeto (opcional — sem a chave, o app usa o otimizador local):

```env
VITE_GEMINI_API_KEY=sua_chave_aqui
VITE_GEMINI_MODEL=gemini-3-flash-preview
```

### Execução

```bash
# Modo web (Vite)
npm run dev

# App desktop (Tauri)
npm run tauri dev

# Build de produção
npm run build
npm run tauri build
```

## Licença

Consulte o arquivo [LICENSE](./LICENSE).
