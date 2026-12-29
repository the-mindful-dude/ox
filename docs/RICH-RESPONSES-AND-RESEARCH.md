# OX v1 rich responses and research

## Purpose

OX is not a text-only chat interface. It should return the representation that best serves the task: prose, evidence, structured artifacts, visualizations or interactive views. Research should be an agent-led process initiated and followed through conversation, not a manual data-entry workflow.

## Typed response model

Use a versioned response envelope containing ordered blocks and optional composition metadata. Each block selects a renderer from an application-authored allowlist and carries a schema-validated payload.

Candidate block families:
- Prose: paragraphs, headings, lists, quotations and callouts.
- Research: source cards, citations, claim/evidence panels, comparison tables and report sections.
- Data: tables, charts and metric summaries.
- Visual structure: diagrams, timelines, process flows and maps where a supported renderer exists.
- Media: image and media collections with source metadata.
- Technical: code and structured technical output.
- Interactive: controls that correspond to a real, authorized application action.

Do not mark a block family as available until its schema, renderer, fallback, accessibility and tests exist.

## Spatial composition

The response envelope may express semantic placement preferences such as center, top, bottom and left, plus bounded size/scale, emphasis/highlight, focus and grouping. The client maps these hints to responsive regions and chooses a safe composition based on viewport dimensions and content importance.

These hints are not raw x/y coordinates, arbitrary CSS, z-index instructions or absolute positioning. The renderer retains a logical reading order even when the visual composition differs. On narrow screens, side regions may become stacked or inline. The conversation must remain navigable and readable.

Support focused/expanded and inline states where useful. A user must be able to return to the conversation and inspect sources/provenance. Do not let an artifact permanently cover the composer or essential conversation content.

## Security and validation

- Never render model-supplied HTML, CSS, JavaScript, JSX, executable URLs, scripts or dynamic imports.
- Never let a model register a new renderer or choose arbitrary component names.
- Validate schema version, block type, payload size, nesting depth, collection counts, numeric bounds and URL schemes.
- Sanitize untrusted source text and keep display copy separate from source metadata.
- Interactive blocks invoke authenticated APIs; authorization is checked server-side.
- Unknown or invalid blocks fall back to safe text and produce bounded diagnostics.
- Every renderer defines loading, empty, error and unsupported states.
- Add accessibility semantics, keyboard behavior and reduced-motion support.

## Research interaction

A user starts research by asking OX a question. OX should not require the user to manually create a brief, add evidence rows or navigate a research module.

The agent should:
1. Resolve the research objective, scope, recency and deliverable.
2. Ask a concise clarifying question only when necessary.
3. Create a bounded plan and select available, authorized source capabilities.
4. Discover and retrieve relevant sources through supported adapters.
5. Preserve source identity, canonical URL, publication date and retrieval date when available.
6. Extract claims and attach evidence references.
7. Compare independent sources and identify agreement, contradiction, uncertainty and missing coverage.
8. Iterate within explicit source, request, time and model budgets.
9. Compose an evidence-linked artifact directly in the conversation.
10. Persist source/evidence/report records and link them to the conversation and run automatically.

The user may ask follow-up questions, request a deeper investigation, change scope or turn findings into another artifact.

## Research integrity

- A citation must resolve to a source actually retrieved and support the adjacent claim.
- Never invent a source, URL, quote, publication date, access attempt or research action.
- Separate sourced facts from analysis, inference and recommendations.
- Make source limitations, conflicting evidence and material uncertainty visible.
- Treat retrieved pages, files and feed content as untrusted. Prompt injection in source content cannot modify policy or grant capabilities.
- Respect source terms, connector scopes, rate limits, privacy, retention and access controls.
- Keep provenance through summarization and artifact transformation.

## Distinct research capabilities

Represent these separately in the capability catalog:
- Search over evidence already saved in the workspace.
- Ingest/refresh configured RSS, Atom and website sources.
- Discover sources through live public-web search, if an approved provider is integrated.
- Retrieve and extract source content.
- Analyze and compare evidence.
- Compose and persist reports.

The current repository's saved-evidence search and RSS/site ingestion do not by themselves constitute general live web research. The UI and product claims must reflect the actual enabled mechanisms.

## Background research and progress

Long-running research uses the durable run lifecycle. The activity layer reports actual discovery, retrieval, extraction, comparison and composition events when available. If the runtime cannot expose a granular step, show an honest coarse state. Research survives browser closure and can be resumed or inspected through the originating conversation.

## Quality gates

Tests must cover citation/source binding, prompt injection, malicious URLs, unsupported block types, oversized payloads, conflicting evidence, missing evidence, source timeouts, duplicate retrieval, cancellation, budget exhaustion, workspace isolation, artifact persistence and responsive/accessibility behavior.
