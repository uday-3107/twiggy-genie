# Design

Calm, appetising, fast to read. Chat first, with the cart always visible.

## Theme
Light and dark, following `prefers-color-scheme`. Define all colours as CSS variables on `:root`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | #FFF8F1 | #17120E | Page |
| `--surface` | #FFFFFF | #221B15 | Cards, panels |
| `--text` | #2B1F17 | #F5EBDD | Body |
| `--muted` | #7A6859 | #B3A292 | Secondary text |
| `--accent` | #E4572E | #FF7A50 | Primary actions, links |
| `--accent-text` | #FFFFFF | #17120E | Text on accent |
| `--ok` | #2E8B57 | #4CC38A | Veg, success, delivered |
| `--warn` | #D98E04 | #F2B33D | Confirm needed, over budget |
| `--danger` | #C0392B | #FF6B5E | Allergen, blocked |
| `--border` | #EADBC8 | #3A2E24 | Dividers |

Veg/egg/nonveg markers use the Indian green, amber, red dot convention in addition to colour, never colour alone.

## Typography
- Headings: **Poppins** 600.
- Body and UI: **Inter** 400/500.
- Tool trace and ids: **JetBrains Mono** 400.
- Scale: 12 / 14 / 16 / 20 / 28 px; body 16 px, line height 1.5.

## Layout
- Desktop: chat left (about 60%), cart and order status right. Tool-call trace collapsible under each assistant message.
- Mobile: single column; cart is a bottom sheet with a total chip.
- 16 px side gutter, 8 px spacing grid, 12 px card radius, no horizontal scroll.

## Components
- Chat bubbles: user right on accent, assistant left on surface.
- Tool-call chip: tool name, status (running/done/error), expandable JSON.
- Cart panel: items, qty, line total, total, ETA, address.
- Confirmation card: items, total, ETA, **Yes, place order** and **Cancel**; amber banner above ₹2,000.
- Order tracker: five-step progress bar with the current step highlighted.

## Accessibility
- Contrast at least 4.5:1 for text; visible focus rings; buttons at least 44 px tall.
- Streaming text in an `aria-live="polite"` region.
- Respect `prefers-reduced-motion`.
