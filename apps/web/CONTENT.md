# Content authoring and revision policy

## Current model
OX stores one platform-specific body per content draft. Each successful edit increments the draft revision and appends an immutable `content_revisions` record. Approvals bind to a specific revision; changing the body invalidates the current approval and returns the draft to review.

The revision history UI can copy any earlier body into the editor. Saving that body creates a new revision; historical rows are never rewritten.

## Platform preflight

The same server-side validator is used when drafts are created or edited and immediately before provider delivery.

| Platform | Authoring cap | Delivery status |
| --- | ---: | --- |
| X | 280 Unicode code points (authoring cap) | Text posts implemented |
| LinkedIn | 3,000 Unicode code points | Text-only member posts implemented |
| Facebook Page | 20,000 code points (workspace cap) | Draft-only; no adapter |
| daily.dev | 20,000 code points (workspace cap) | Draft-only; no adapter |

X uses weighted character accounting, including URL and Unicode handling. The local 280-code-point cap is not an exact replica of X's weighted algorithm. Emoji, CJK text and URLs may be counted differently, so the provider may still reject a draft that passes local preflight. The provider API remains authoritative and may still reject a post. LinkedIn media and organization-page publishing are not implemented. Facebook Page and daily.dev drafts are labelled draft-only.

## Safety boundaries
- Platform validation is performed on the server; client counters are advisory.
- Publishing revalidates content before credentials are used and again at the provider adapter boundary.
- A revision change invalidates approval; approval and scheduling remain separate operations.
- AI-assisted regeneration is not implemented. Future regeneration must retain provider/model provenance and save as a new revision only after explicit user action.
- Shared content ideas with multiple platform variants are not implemented; each draft currently targets one platform.
