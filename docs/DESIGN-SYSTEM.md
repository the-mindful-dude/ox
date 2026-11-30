# OX design system

## Visual identity

OX is an editorial operations workspace: composed, intelligent and quietly capable. It should feel like a mature professional product rather than a terminal, gaming interface or generic AI template.

## Color

- Signature accent: restrained lilac-purple.
- Light mode: soft neutral-lavender canvas, white cards, dark ink text, clear borders.
- Dark mode: deep plum-charcoal canvas, lifted purple-tinted surfaces, near-white text and soft lilac accent.
- Status colors are semantic and must be paired with text/icons.

Maintain WCAG AA contrast for normal text (4.5:1) and large text (3:1). Muted text must remain readable; never lower opacity to the point that labels disappear. Focus rings must be visible in both themes.

## Typography

- **IBM Plex Sans:** primary UI typography.
- **Instrument Serif:** restrained editorial display headings.
- **IBM Plex Mono:** timestamps, identifiers and compact numerical metadata only.

Avoid monospaced body text, all-caps microcopy overload and excessive letter spacing.

## Interaction

- Keyboard-visible focus.
- Accessible labels and touch targets.
- Loading, empty, error, disabled and success states.
- Confirmation for destructive or externally visible actions.
- Status must not rely on color alone.
- Motion is restrained and respects reduced-motion preferences.

## Responsive behavior

Web layouts adapt from desktop to mobile. Android uses the same tokens and domain semantics with native navigation, safe-area handling, back behavior and push notification entry points.

## Design QA

Review all key screens in light and dark themes at narrow mobile, tablet and desktop widths. Check body text, muted labels, disabled controls, badges, chart labels, input placeholders, focus states and overlays. Use contrast checks on actual rendered color pairs, not only token values.
