import logging
import os
import re
from urllib.parse import unquote, urlparse

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel

from . import ka
from .config import get_workspace_client

log = logging.getLogger("markets-research")

router = APIRouter()


class HistoryTurn(BaseModel):
    role: str  # "user" | "assistant"
    content: str


class AskBody(BaseModel):
    question: str
    history: list[HistoryTurn] = []


@router.post("/ask")
async def ask(body: AskBody):
    if not body.question.strip():
        raise HTTPException(status_code=400, detail="question is required")

    history = [{"role": h.role, "content": h.content} for h in body.history]
    history.append({"role": "user", "content": body.question})

    try:
        resp = await ka.ask(history)
    except Exception as e:
        log.exception("KA request failed")
        raise HTTPException(status_code=502, detail=f"KA request failed: {e}")

    return ka.normalize(resp)


def _resolve_volume_path(raw: str) -> str:
    """Accept either a full citation URL or a /Volumes/... path; return canonical volume path."""
    s = unquote(raw)
    # If it's a URL, extract the path component
    if s.startswith("http://") or s.startswith("https://"):
        u = urlparse(s)
        path = u.path
        # Strip the common Databricks files API prefixes
        for prefix in ("/ajax-api/2.0/fs/files", "/api/2.0/fs/files"):
            if path.startswith(prefix):
                path = path[len(prefix):]
                break
        s = path
    if not s.startswith("/Volumes/"):
        raise HTTPException(
            status_code=400,
            detail="Path must be a Unity Catalog volume path (/Volumes/...)",
        )
    return s


_HTML_TAG_RE = re.compile(r"<[^>]+>")
_BLOCK_CLOSE_RE = re.compile(
    r"</(?:td|th|tr|p|li|h[1-6]|div|article|section|blockquote)>", re.IGNORECASE
)
_ENTITY_MAP = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&nbsp;": " ",
}


def _candidates_from_fragment(text: str) -> list[str]:
    """Turn a citation text-fragment into searchable phrases, longest first.

    KA sometimes serializes the source extraction with HTML structure
    (`<table><tr><td>…`). Stripping tags blindly concatenates table cells into
    one giant unmatchable run, so we first convert block-level *closing* tags
    into paragraph breaks, then strip the rest. The result is one phrase per
    natural cell / paragraph, which we then sort by length so the most-specific
    candidate is searched first.
    """
    s = _BLOCK_CLOSE_RE.sub("\n\n", text)
    for k, v in _ENTITY_MAP.items():
        s = s.replace(k, v)
    s = _HTML_TAG_RE.sub(" ", s)

    parts = [" ".join(p.split()) for p in re.split(r"\n{2,}", s)]
    # Drop very short phrases — they tend to be column headers / generic labels
    # ("View", "Recent reports") that match unrelated text on the page.
    parts = [p for p in parts if len(p.split()) >= 5]
    # Dedupe while preserving longest-first order.
    seen: set[str] = set()
    out: list[str] = []
    for p in sorted(parts, key=lambda x: -len(x)):
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


_STOPWORDS = {
    "the", "and", "for", "are", "but", "with", "this", "that", "from", "have",
    "has", "they", "will", "our", "their", "been", "them", "who", "when",
    "where", "what", "how", "why", "into", "than", "then", "such", "also",
    "would", "could", "should", "may", "might", "can", "of", "to", "in", "on",
    "at", "as", "is", "by", "we", "an", "a", "or", "be", "it", "its",
}


def _content_tokens(s: str) -> set[str]:
    """Extract meaningful content tokens from a string: words ≥3 chars and
    numerics/percent/dollar values, stopwords removed."""
    tokens = re.findall(r"[A-Za-z][A-Za-z\-]+|[0-9][\w./%$,'-]*", s.lower())
    out: set[str] = set()
    for t in tokens:
        if t in _STOPWORDS:
            continue
        if t[0].isdigit() or len(t) >= 3:
            out.add(t)
    return out


def _highlight_pdf(
    pdf_bytes: bytes, page: int, text: str, hint: str = ""
) -> bytes:
    """Add highlight annotations on the cited PDF page.

    KA citations often contain an entire HTML table or article block as the
    source span — many cells, only one of which is the actual answer. We split
    the fragment into per-cell candidates and use `hint` (the KA prose answer)
    to pick the candidate with the strongest token overlap. Without the hint,
    we fall back to the longest candidate.
    """
    if not text:
        return pdf_bytes
    try:
        import pymupdf  # PyMuPDF
    except ImportError:
        log.warning("pymupdf not available; skipping highlight")
        return pdf_bytes

    candidates = _candidates_from_fragment(text)
    if not candidates:
        return pdf_bytes

    # Score candidates by overlap with the hint when available; otherwise sort
    # longest-first as a heuristic for specificity.
    hint_tokens = _content_tokens(hint) if hint else set()
    if hint_tokens:
        def score(c: str) -> tuple:
            ct = _content_tokens(c)
            overlap = len(ct & hint_tokens)
            return (-overlap, -len(c))  # primary: max overlap, tiebreak: longer
        candidates = sorted(candidates, key=score)
        # Drop zero-overlap candidates so we never highlight a clearly-unrelated
        # cell (e.g., a different commodity row in the same table).
        non_zero = [c for c in candidates if _content_tokens(c) & hint_tokens]
        if non_zero:
            candidates = non_zero

    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        log.exception("Could not open PDF for highlighting")
        return pdf_bytes

    try:
        page_order: list[int] = []
        if 1 <= page <= len(doc):
            page_order.append(page - 1)
        page_order.extend(i for i in range(len(doc)) if i not in page_order)

        for pno in page_order:
            p = doc[pno]
            matched = False
            for cand in candidates:
                rects = p.search_for(cand, quads=False)
                if not rects:
                    continue
                for r in rects:
                    ann = p.add_highlight_annot(r)
                    ann.set_colors(stroke=(1.0, 0.85, 0.30))  # warm gold
                    ann.update()
                matched = True
                break
            if matched:
                break

        return doc.tobytes()
    finally:
        doc.close()


@router.get("/file")
def serve_file(
    path: str = Query(..., description="UC volume path or full citation URL"),
    page: int = Query(0, description="Page number (1-indexed) to anchor a highlight on"),
    highlight: str = Query("", description="Text to highlight (text-fragment from citation)"),
    hint: str = Query("", description="Answer prose used to pick the most relevant cell"),
):
    """Stream a PDF (or other file) from a Unity Catalog volume through the app.

    If `highlight` is provided, search for the text on `page` and inject a yellow
    highlight annotation before streaming. If `hint` is also provided, use it to
    score candidate phrases so we highlight only the cell most relevant to the
    answer (rather than every long cell in the cited table).
    """
    vpath = _resolve_volume_path(path)
    try:
        w = get_workspace_client()
        resp = w.files.download(vpath)
    except Exception as e:
        log.exception("Volume file download failed: %s", vpath)
        raise HTTPException(status_code=502, detail=f"Could not load file: {e}")

    filename = os.path.basename(vpath) or "file"
    is_pdf = filename.lower().endswith(".pdf")
    content_type = "application/pdf" if is_pdf else (
        resp.content_type or "application/octet-stream"
    )
    body = resp.contents.read()

    if is_pdf and highlight:
        body = _highlight_pdf(body, page=page, text=highlight, hint=hint)

    headers = {
        "Content-Disposition": f'inline; filename="{filename}"',
        "Cache-Control": "private, max-age=300",
    }
    return Response(content=body, media_type=content_type, headers=headers)
