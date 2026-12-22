# Rumo

Aplicativo desktop para planejamento e otimização de rotas de entrega.

Organize motoristas, lojas, capacidades de carga e janelas de recebimento em uma matriz visual com cálculo de trajeto, estimativa de diesel, mapa interativo e otimização assistida por IA.

## Recursos

- **Matriz de rotas**: atribuição visual de entregas por motorista com métricas de distância, tempo, carga e custo de diesel.
- **Otimização de trajeto**: ordenação e redistribuição de entregas com suporte a **Gemini IA** (e fallback local).
- **Mapa interativo**: visualização de rotas, camadas de fluxo, trânsito, semáforos e detalhes de cada parada via **MapLibre GL**.
- **Cadastros e configurações**: gestão de lojas, motoristas, itinerários diários, matriz/CD padrão e parâmetros operacionais.

## Stack

- **Desktop**: Tauri v2 (Rust)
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
