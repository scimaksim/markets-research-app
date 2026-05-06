import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from server import metadata
from server.routes import router as api_router

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Pre-load IE metadata so the first chat response can enrich citations
    # without paying a warehouse round-trip.
    try:
        metadata.warm()
    except Exception:
        logging.getLogger("markets-research").exception("Initial metadata warm failed")
    yield


app = FastAPI(title="Global Markets Research", lifespan=lifespan)
app.include_router(api_router, prefix="/api")


frontend_dir = os.path.join(os.path.dirname(__file__), "frontend", "dist")
assets_dir = os.path.join(frontend_dir, "assets")

if os.path.isdir(assets_dir):
    app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")


@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    index = os.path.join(frontend_dir, "index.html")
    if os.path.exists(index):
        return FileResponse(index)
    return {"detail": "frontend not built"}
