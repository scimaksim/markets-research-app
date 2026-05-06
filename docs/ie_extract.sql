-- Populate the Information Extraction output table consumed by the app.
--
-- Run once, then re-run whenever the source PDFs change. The app reads
-- this table at startup and refreshes every 30 minutes.
--
-- Prerequisites:
--   * Agent Bricks > Information Extraction project deployed with the
--     schema in the ai_extract() call below.
--   * UC volume `users.maksim_nikiforov.securities` populated with PDFs.
--   * SQL warehouse with AI Functions enabled.

CREATE OR REPLACE TABLE users.maksim_nikiforov.securities_metadata AS
WITH parsed_documents AS (
  SELECT
    path,
    ai_parse_document(
      content,
      map('version', '2.0', 'descriptionElementTypes', '*')
    ) AS parsed
  FROM read_files('/Volumes/users/maksim_nikiforov/securities', format => 'binaryFile')
)
SELECT
  regexp_extract(path, '([^/]+)$', 1) AS filename,
  path,
  parsed AS parsed_content,
  ai_extract(
    parsed,
    '{
      "title": {
        "type": "string",
        "description": "The specific headline of this issue, not the publication series. Found near the top of page 1, usually 2-8 words. Strip BofA branding and do not include the subtitle."
      },
      "subtitle": {
        "type": "string",
        "description": "The single line directly under the title — typically a tagline or thesis statement summarizing the title. Empty if not present."
      },
      "publication_date": {
        "type": "string",
        "description": "The publication date of this report in ISO 8601 YYYY-MM-DD format. If only month/year is given, use the first day of that month. If no date can be found, downstream handling may return null."
      },
      "publication_series": {
        "type": "string",
        "description": "The name of the recurring research series this issue belongs to, appearing as a single line above the title on page 1."
      },
      "asset_classes": {
        "type": "array",
        "description": "Top-level asset class plus, when meaningful, a sub-class from a controlled vocabulary. At least one element is required.",
        "items": {"type": "string"}
      },
      "region": {
        "type": "string",
        "description": "The primary geographic focus of the report, selected from a predefined list (e.g., Global, US, Europe, etc.)."
      },
      "tickers": {
        "type": "array",
        "description": "Tradable instrument identifiers explicitly mentioned as the subject of analysis. May be empty.",
        "items": {"type": "string"}
      },
      "authors": {
        "type": "array",
        "description": "Full names of the analysts credited as authors, stripped of credentials. May be empty.",
        "items": {"type": "string"}
      },
      "house_view": {
        "type": "string",
        "description": "The directional call of the report, written as a single complete sentence (≤ 30 words)."
      },
      "one_line_abstract": {
        "type": "string",
        "description": "A standalone summary of the report in 1-2 sentences, written in declarative third-person prose."
      }
    }',
    options => map(
      'version', '2.1',
      'instructions', 'Skip the 6-12 line legal disclaimer at the top of every PDF — start parsing from the first content line (usually the 8-digit report ID or the publication-series label). For publication_date and authors specifically, scan the full document, not just page 1 — those fields typically appear in headers, footers, or the disclosures section.',
      'enableCitations', 'true',
      'enableConfidenceScores', 'true'
    )
  ) AS extracted
FROM parsed_documents
WHERE parsed IS NOT NULL;

-- Grant the deployed app's service principal SELECT access.
-- Replace the SP client_id below with your app's SP.
-- GRANT SELECT ON TABLE users.maksim_nikiforov.securities_metadata
-- TO `<app-service-principal-client-id>`;
