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
  <img src="./docs/showcase/01-matriz-rotas.jpg" alt="Matriz de Rotas" width="49%" />
  <img src="./docs/showcase/02-otimizacao-ia-matriz-nxn.jpg" alt="Otimização N×N & IA" width="49%" />
</p>
<p align="center">
  <img src="./docs/showcase/03-mapa-interativo.jpg" alt="Mapa Interativo" width="49%" />
  <img src="./docs/showcase/04-pedidos-do-dia.jpg" alt="Pedidos do Dia & Frota IA" width="49%" />
</p>
<p align="center">
  <img src="./docs/showcase/05-calendario-itinerarios.jpg" alt="Calendário de Itinerários" width="49%" />
  <img src="./docs/showcase/06-cadastros-sqlite.jpg" alt="Cadastros & SQLite Local" width="49%" />
</p>

## Recursos

- **Matriz de rotas**: atribuição visual de entregas por motorista com métricas de distância, tempo, carga e custo de diesel.
- **Otimização de trajeto**: ordenação e redistribuição de entregas com suporte a **Gemini IA** (e fallback local).
- **Mapa interativo**: visualização de rotas, camadas de fluxo, trânsito, semáforos e detalhes de cada parada via **MapLibre GL**.
- **Cadastros e configurações**: gestão de lojas, motoristas, itinerários diários, matriz/CD padrão e parâmetros operacionais.

## Stack

- **Desktop**: Tauri v2 (Rust)
- **Banco local**: SQLite (AppData)
- **Frontend**: TypeScript + Vite
- **Mapas e rotas**: MapLibre GL + OSRM + Nominatim / ViaCEP
- **IA**: Google Gemini API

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
