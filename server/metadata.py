"""Load extracted document metadata from a Delta table populated by Agent
Bricks Information Extraction.

The IE output is a Variant column shaped like:
  {error_message, metadata, response: {<field>: {value, confidence_score, citation_ids}, ...}}

This module flattens that into a flat dict per filename and caches the result
in memory. For 9 documents the table is tiny — we just reload every 30 minutes.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Optional

from .config import get_workspace_client

log = logging.getLogger("markets-research")

METADATA_TABLE = os.environ.get(
    "METADATA_TABLE", "users.maksim_nikiforov.securities_metadata"
)
WAREHOUSE_ID = os.environ.get("WAREHOUSE_ID", "4b9b953939869799")
REFRESH_SECONDS = 30 * 60


@dataclass
class DocMetadata:
    filename: str
    title: Optional[str] = None
    subtitle: Optional[str] = None
    publication_date: Optional[str] = None
    publication_series: Optional[str] = None
    region: Optional[str] = None
    asset_classes: list[str] = None  # type: ignore[assignment]
    tickers: list[str] = None  # type: ignore[assignment]
    authors: list[str] = None  # type: ignore[assignment]
    house_view: Optional[str] = None
    one_line_abstract: Optional[str] = None

    def __post_init__(self) -> None:
        if self.asset_classes is None:
            self.asset_classes = []
        if self.tickers is None:
            self.tickers = []
        if self.authors is None:
            self.authors = []

    def to_dict(self) -> dict[str, Any]:
        return {
            "filename": self.filename,
            "title": self.title,
            "subtitle": self.subtitle,
            "publication_date": self.publication_date,
            "publication_series": self.publication_series,
            "region": self.region,
            "asset_classes": self.asset_classes,
            "tickers": self.tickers,
            "authors": self.authors,
            "house_view": self.house_view,
            "one_line_abstract": self.one_line_abstract,
        }


_cache: dict[str, DocMetadata] = {}
_cache_loaded_at: float = 0.0
_lock = threading.Lock()


def _scalar(field: Any) -> Optional[str]:
    """`{value: ..., confidence_score: ..., citation_ids: [...]}` → value."""
    if not isinstance(field, dict):
        return None
    v = field.get("value")
    if v is None or v == "":
        return None
    return str(v)


def _array(field: Any) -> list[str]:
    """`[{value: ..., ...}, ...]` → [value, value, ...]"""
    if not isinstance(field, list):
        return []
    out: list[str] = []
    for item in field:
        v = _scalar(item)
        if v:
            out.append(v)
    return out


def _parse_response(response_json: str, filename: str) -> DocMetadata:
    try:
        r = json.loads(response_json) if response_json else {}
    except json.JSONDecodeError:
        log.warning("Bad metadata JSON for %s", filename)
        r = {}
    return DocMetadata(
        filename=filename,
        title=_scalar(r.get("title")),
        subtitle=_scalar(r.get("subtitle")),
        publication_date=_scalar(r.get("publication_date")),
        publication_series=_scalar(r.get("publication_series")),
        region=_scalar(r.get("region")),
        asset_classes=_array(r.get("asset_classes")),
        tickers=_array(r.get("tickers")),
        authors=_array(r.get("authors")),
        house_view=_scalar(r.get("house_view")),
        one_line_abstract=_scalar(r.get("one_line_abstract")),
    )


def _load_from_warehouse() -> dict[str, DocMetadata]:
    """One-shot SQL Statement API call — returns {filename: DocMetadata}."""
    w = get_workspace_client()
    statement = (
        f"SELECT filename, to_json(extracted:response) AS response_json "
        f"FROM {METADATA_TABLE}"
    )
    log.info("Loading metadata from %s", METADATA_TABLE)
    resp = w.statement_execution.execute_statement(
        warehouse_id=WAREHOUSE_ID,
        statement=statement,
        wait_timeout="30s",
    )
    state = resp.status.state.value if resp.status and resp.status.state else ""
    if state != "SUCCEEDED":
        msg = ""
        if resp.status and resp.status.error:
            msg = resp.status.error.message or ""
        raise RuntimeError(f"Metadata query state={state}: {msg}")

    out: dict[str, DocMetadata] = {}
    rows = (resp.result.data_array if resp.result else None) or []
    for row in rows:
        filename, response_json = row[0], row[1]
        if not filename:
            continue
        out[filename] = _parse_response(response_json or "", filename)
    log.info("Loaded metadata for %d documents", len(out))
    return out


def _refresh_if_stale() -> None:
    global _cache, _cache_loaded_at
    now = time.time()
    if _cache and now - _cache_loaded_at < REFRESH_SECONDS:
        return
    with _lock:
        if _cache and now - _cache_loaded_at < REFRESH_SECONDS:
            return
        try:
            _cache = _load_from_warehouse()
            _cache_loaded_at = now
        except Exception:
            log.exception("Metadata load failed; keeping prior cache")
            if not _cache:
                # First load failed — set empty cache so callers get a clean miss
                # instead of repeatedly hammering a broken warehouse.
                _cache = {}
                _cache_loaded_at = now


def lookup(filename: str) -> Optional[DocMetadata]:
    if not filename:
        return None
    _refresh_if_stale()
    return _cache.get(filename)


def warm() -> None:
    """Force a load. Call once at app startup so the first request is fast."""
    _refresh_if_stale()
