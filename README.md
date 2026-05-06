# Global Markets Research

A Databricks App that turns a corpus of research PDFs into a chat-driven research desk.

![Global Markets Research — chat interface with rich Sources card](docs/screenshot.png)

- **Q&A** is powered by an [Agent Bricks **Knowledge Assistant**](https://docs.databricks.com/aws/en/generative-ai/agent-bricks/knowledge-assistant).
- **Source-panel metadata** (title, series, region, date, authors, asset classes, tickers, house view) comes from an [Agent Bricks **Information Extraction**](https://docs.databricks.com/aws/en/generative-ai/agent-bricks/information-extraction) job persisted to a Delta table.
- **PDF citations** open in an in-app side panel with the cited line highlighted via a server-side annotation injected with PyMuPDF.

## Architecture

```
Browser ──▶ Databricks App
            │
            ├─ FastAPI  ──▶ Knowledge Assistant endpoint   (chat answers + URL citations)
            │           ──▶ SQL warehouse                  (IE metadata at startup, refreshed every 30 min)
            │           ──▶ UC Volume (PDFs)               (proxy + PyMuPDF highlight overlay)
            │
            └─ React/TypeScript SPA (Vite)
```

| Layer | Stack |
| --- | --- |
| Backend | FastAPI · uv · `databricks-sdk` · `httpx` · `pymupdf` |
| Frontend | React 18 · TypeScript · Vite · `react-markdown` |
| Data plane | Knowledge Assistant serving endpoint · UC Volume PDFs · IE Delta table |

## Repository layout

```
.
├── app.py                  # FastAPI entrypoint + SPA static-file mount
├── app.yaml                # Databricks App runtime config
├── databricks.yml          # Asset Bundle definition
├── pyproject.toml          # Backend deps (managed by uv)
├── server/
│   ├── config.py           # Workspace client + env-driven config
│   ├── ka.py               # Knowledge Assistant client (Responses-API shape)
│   ├── metadata.py         # IE Delta table loader (cached, 30-min refresh)
│   └── routes.py           # /api/ask, /api/file (PDF proxy w/ highlight)
└── frontend/
    └── src/                # React SPA
```

## Prerequisites

| Resource | What's needed |
| --- | --- |
| Workspace | Databricks workspace with Apps, Knowledge Assistant, and Information Extraction enabled. |
| KA endpoint | A Knowledge Assistant indexed against the same UC Volume of PDFs. |
| IE table | Delta table populated by the IE schema described below — produced by running the IE-generated SQL wrapped in `CREATE OR REPLACE TABLE …`. |
| App SP grants | `CAN_QUERY` on the KA endpoint, `READ VOLUME` on the PDF volume, and `SELECT` on the IE table. |
| CLI | `databricks` ≥ 0.290, `uv`, Node 20+. |

## IE schema

The app expects the IE output table to have a `Variant` column called `extracted` with this shape (per row):

```
{
  response: {
    title:               { value: STRING, confidence_score, citation_ids },
    subtitle:            { value: STRING, confidence_score, citation_ids },
    publication_date:    { value: STRING, confidence_score, citation_ids },
    publication_series:  { value: STRING, confidence_score, citation_ids },
    region:              { value: STRING, confidence_score, citation_ids },
    asset_classes:       [ { value: STRING, confidence_score, citation_ids } ],
    tickers:             [ { value: STRING, ... } ],
    authors:             [ { value: STRING, ... } ],
    house_view:          { value: STRING, ... },
    one_line_abstract:   { value: STRING, ... }
  },
  metadata: { ... bbox citations from ai_extract ... }
}
```

The table also needs a `filename` column for join keys against KA citation URLs. The CTAS template lives in [`docs/ie_extract.sql`](docs/ie_extract.sql).

## Local dev loop

```bash
# install backend deps
uv sync

# install + build frontend
cd frontend && npm install && npm run build && cd ..

# run backend (assumes a Databricks CLI profile named FIELD)
DATABRICKS_PROFILE=FIELD uv run uvicorn app:app --reload --port 8000

# run frontend dev server (proxies /api → :8000)
cd frontend && npm run dev
```

Open http://localhost:5173.

## Deploy via DABs

```bash
# build the SPA so dist/ ships with the bundle
cd frontend && npm run build && cd ..

# validate
databricks bundle validate -t dev -p FIELD

# deploy (uploads files, creates/updates the app resource)
databricks bundle deploy -t dev -p FIELD

# push code to the running app (separate step from `deploy`)
databricks bundle run markets_research -t dev -p FIELD
```

If you previously created the app outside the bundle, delete it first (DABs cannot adopt manually-created Apps):

```bash
databricks apps delete markets-research -p FIELD
```

## Env variables

| Var | Purpose | Default |
| --- | --- | --- |
| `KA_ENDPOINT_URL` | Full `/invocations` URL of the Knowledge Assistant endpoint. | (set in `databricks.yml`) |
| `METADATA_TABLE` | UC three-part name of the IE output table. | `users.maksim_nikiforov.securities_metadata` |
| `WAREHOUSE_ID` | SQL warehouse used to load IE metadata at startup. | `4b9b953939869799` |
| `DATABRICKS_PROFILE` | Local-dev only — chooses the CLI profile for SDK auth. | `FIELD` |

## What's intentionally not in this repo

- The PDFs themselves (live in a UC volume).
- The IE project configuration (lives in Agent Bricks UI).
- Any service-principal credentials (the deployed app uses ambient SP auth; local dev uses a CLI profile).
