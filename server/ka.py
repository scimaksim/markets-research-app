"""Agent Bricks Knowledge Assistant client.

The endpoint accepts the OpenAI Responses-API shape:

    POST /serving-endpoints/<name>/invocations
    {"input": [{"role": "user|assistant", "content": "..."}, ...]}

and returns:

    {
      "model": "kbqa_agent",
      "output": [
        {
          "type": "message",
          "role": "assistant",
          "content": [
            {"type": "output_text", "text": "...", "annotations": [
                {"type": "url_citation", "url": "...", "title": "file.pdf"}
            ]},
            ...
          ]
        }
      ],
      "custom_outputs": {"sources_used": true}
    }
"""

import re
from typing import Any
from urllib.parse import unquote, urlparse

import httpx

from . import metadata
from .config import KA_ENDPOINT_URL, get_bearer_token


async def ask(history: list[dict[str, str]]) -> dict[str, Any]:
    if not history:
        raise ValueError("history must not be empty")
    token = get_bearer_token()
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=15.0)) as c:
        r = await c.post(
            KA_ENDPOINT_URL,
            json={"input": history},
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
        )
        r.raise_for_status()
        return r.json()


_FILENAME_RE = re.compile(r"/([^/?#]+\.pdf)(?:[?#]|$)", re.IGNORECASE)


def _filename_from_url(url: str) -> str | None:
    """Extract a PDF filename from a citation URL.

    KA citation URLs look like
      .../ajax-api/2.0/fs/files/Volumes/.../FOO.pdf#page=1:~:text=...
    so the filename is the last path segment ending in .pdf.
    """
    if not url:
        return None
    try:
        path = unquote(urlparse(url).path)
    except Exception:
        path = url
    m = _FILENAME_RE.search(path) or _FILENAME_RE.search(url)
    return m.group(1) if m else None


def _attach_metadata(citation: dict[str, Any]) -> dict[str, Any]:
    fn = _filename_from_url(citation.get("url", ""))
    if not fn:
        return citation
    md = metadata.lookup(fn)
    if md:
        citation["metadata"] = md.to_dict()
    return citation


def normalize(resp: dict[str, Any]) -> dict[str, Any]:
    """Flatten the Responses-API output into chunks the frontend can render."""
    chunks: list[dict[str, Any]] = []
    citations: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for msg in resp.get("output") or []:
        if msg.get("type") != "message":
            continue
        for piece in msg.get("content") or []:
            if piece.get("type") != "output_text":
                continue
            text = piece.get("text") or ""
            anns = piece.get("annotations") or []
            chunk_citations: list[int] = []
            for a in anns:
                if a.get("type") != "url_citation":
                    continue
                url = a.get("url") or ""
                if not url:
                    continue
                if url not in seen_urls:
                    seen_urls.add(url)
                    citations.append(
                        _attach_metadata({"title": a.get("title") or "Source", "url": url})
                    )
                chunk_citations.append(
                    next(i for i, c in enumerate(citations) if c["url"] == url)
                )
            chunks.append({"text": text, "citations": chunk_citations})

    return {
        "chunks": chunks,
        "citations": citations,
        "sources_used": (resp.get("custom_outputs") or {}).get(
            "sources_used", False
        ),
    }
