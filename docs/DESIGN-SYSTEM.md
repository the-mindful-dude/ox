# OX design system

## Product character

OX v1 is a premium, chat-first agent experience. The authenticated interface should feel deliberate, precise and editorial—not like a generic AI chat template, a social-media scheduler or an enterprise dashboard.

The conversation is the primary surface. The initial state is quiet, with the prompt composer anchored near the bottom. Chat remains dominant after submission. Keep the tab layout but reduce primary destinations to a minimal set (proposed: Chat, Work, Automations). Expose resources, integrations, capabilities and agent preferences contextually through the plus button inside the composer.

Use restrained surfaces, clear hierarchy, breathable spacing, quiet borders and purposeful accent color. Subtle translucent/blurred activity surfaces are allowed only as a secondary layer driven by real execution events. Avoid decorative gradients, excessive glass effects, oversized empty cards, generic pill controls and ornamental animation. Preserve the existing public landing page visual design.

## Color tokens

The shared source of truth is packages/design-tokens/src/tokens.css.

| Token | Dark value | Purpose |
|---|---|---|
| --ox-bg | #050506 | Black-void application canvas |
| --ox-surface | #0b0b0e | Primary surface and sidebar |
| --ox-surface-raised | #111115 | Elevated cards, menus and inputs |
| --ox-surface-hover | #18181e | Hover and active surface |
| --ox-fg | #f1f0f4 | Primary text |
| --ox-muted | #92909b | Secondary text |
| --ox-border | #202027 | Subtle separation |
| --ox-accent | #8874cf | Signature lilac accent |
| --ox-accent-soft | #211c32 | Accent-tinted selection surfaces |

The accent is identical in light and dark modes. Dark mode must remain genuinely black/charcoal; do not shift the full canvas toward purple. Status colors are semantic and must be paired with text or icons.

Maintain WCAG AA contrast for normal text (4.5:1) and large text (3:1). Check actual foreground/background pairs in both themes. Never hide disabled, placeholder or metadata text through excessive opacity.

## Component system

apps/web/components/ui is the source-controlled shadcn/ui component layer. Components use Radix primitives for accessible interaction and CVA for variants.

Current shared primitives:
- Button, Card, Badge, Input, Textarea
- Select, ScrollArea, Separator, Avatar
- DropdownMenu, Tabs, Dialog and Tooltip

Rules:
- Feature pages consume shared components; do not implement one-off browser-native controls.
- Do not use native select, button, input or textarea directly in feature UI.
- Keep Radix-backed keyboard behavior, focus management, screen-reader semantics and disabled states.
- Extend the shared component when a pattern is reused; do not fork near-identical versions.
- Use cn() for class composition.
- Avoid visible native scrollbars. Use the shared ScrollArea for bounded regions.
- Keep layout composition in feature styles and primitive styling in the shared component layer/global styles.

## Typography

Use a clean UI sans-serif for navigation, controls and body content. Use a restrained display treatment for page titles. Reserve monospace for identifiers, timestamps and technical metadata. Avoid all-caps overload and excessive tracking.

## Interaction and motion

- Keyboard-visible focus and accessible names are mandatory.
- Provide loading, empty, error, disabled and success states.
- Confirm destructive or externally visible actions.
- Status must not rely on color alone.
- Use motion to clarify state or hierarchy, not as decoration.
- Ambient activity cards may use restrained blur, translucency and depth, but must remain readable, low contrast and subordinate to conversation content. Avoid stacking many expensive backdrop-filter layers.
- Animate activity only from actual state transitions/events; never simulate research progress with arbitrary timers.
- Rich artifact placement uses semantic layout hints and responsive constraints, not absolute positioning from model output.
- Respect prefers-reduced-motion.
- No live operation is implied by a preview control or mock state.

## Responsive behavior

Support desktop, tablet and narrow mobile layouts. Navigation may collapse to icon-only on tablet and must remain discoverable with accessible labels/tooltips. Avoid horizontal page overflow. Scrollable regions must use the shared scroll component and remain keyboard accessible.

## Design QA

Review the overview, agent, research, sources, content, approvals, calendar, analytics and settings views at mobile, tablet and desktop widths. Check light and dark themes, text contrast, badges, focus states, dialogs, menus, select popovers, custom scrollbars and reduced-motion behavior. Use an actual browser for visual verification; a successful build is not a substitute for visual QA.


## Chat-first composer and navigation

- The composer is a primary product surface, not a generic textarea inside a card. Its geometry, padding, control alignment, focus treatment, expansion and send/stop states must be deliberately designed.
- The plus menu is compact, grouped and contextual. It must distinguish connected, available, requires-setup and unavailable resources.
- The chat header is minimal. Avoid dense workspace headers, redundant breadcrumbs and multiple competing navigation rows.
- Primary tabs remain visible and consistent but should not expose every resource/domain object as a top-level destination.
- On mobile, the composer respects safe areas and virtual keyboard insets; the conversation remains scrollable and the composer does not cover the last message.

## Rich artifacts and ambient activity

- Rich response blocks must use accessible, typed renderers with stable spacing and predictable sizing.
- Center/top/bottom/left are semantic placement preferences interpreted by a responsive composition system.
- Charts, tables, source panels, maps, diagrams and media must have clear hierarchy and readable fallbacks.
- Ambient activity cards sit behind or beside the primary conversation layer, never underneath text in a way that reduces contrast. Their blur and transparency must not impair legibility.
- Every state must have a non-animated equivalent. Focus, keyboard navigation and screen-reader order must follow the logical content order, not decorative visual placement.
