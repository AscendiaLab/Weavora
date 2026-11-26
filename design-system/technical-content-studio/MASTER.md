# Design System Master File

> **LOGIC:** When building a specific page, first check `design-system/pages/[page-name].md`.
> If that file exists, its rules **override** this Master file.
> If not, strictly follow the rules below.

---

**Project:** Weavora Content Workspace
**Generated:** 2026-11-17 10:03:29
**Category:** Technical Editorial Workspace
**Design Dials:** Variance 2/10 (Restrained) | Motion 2/10 (Quiet) | Density 8/10 (Information-first)

---

## Global Rules

### Color Palette

| Role | Hex | CSS Variable |
|------|-----|--------------|
| Primary | `#0F1419` | `--color-primary` |
| On Primary | `#FFFFFF` | `--color-on-primary` |
| Secondary | `#536471` | `--color-secondary` |
| Accent/CTA | `#1D9BF0` | `--color-accent` |
| Background | `#FFFFFF` | `--color-background` |
| Foreground | `#0F1419` | `--color-foreground` |
| Muted | `#F7F9F9` | `--color-muted` |
| Border | `#EFF3F4` | `--color-border` |
| Destructive | `#DC2626` | `--color-destructive` |
| Ring | `#1D9BF0` | `--color-ring` |

**Color Notes:** X-inspired white, ink and blue. Blue is reserved for links, active navigation and focus states.

### Typography

- **Heading Font:** System Sans
- **Body Font:** System Sans
- **Mood:** open, compact, familiar, editorial, information-first
- **Font source:** system stack; no remote font dependency

**CSS Import:**
```css
font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
```

### Spacing Variables

*Density: 7/10 — Standard*

| Token | Value | Usage |
|-------|-------|-------|
| `--space-xs` | `4px` / `0.25rem` | Tight gaps |
| `--space-sm` | `8px` / `0.5rem` | Icon gaps, inline spacing |
| `--space-md` | `16px` / `1rem` | Standard padding |
| `--space-lg` | `24px` / `1.5rem` | Section padding |
| `--space-xl` | `32px` / `2rem` | Large gaps |
| `--space-2xl` | `48px` / `3rem` | Section margins |
| `--space-3xl` | `64px` / `4rem` | Hero padding |

### Shadow Depths

| Level | Value | Usage |
|-------|-------|-------|
| `--shadow-sm` | `none` | Default surfaces |
| `--shadow-md` | `0 10px 28px rgba(15,20,25,.08)` | Modal and temporary overlays |
| `--shadow-lg` | `0 18px 45px rgba(15,20,25,.2)` | Modal only |
| `--shadow-xl` | `none` | Avoid decorative elevation |

---

## Component Specs

### Buttons

```css
/* Primary Button */
.btn-primary {
  background: #0F1419;
  color: white;
  padding: 12px 24px;
  border-radius: 999px;
  font-weight: 700;
  transition: background 200ms ease;
  cursor: pointer;
}

.btn-primary:hover {
  background: #272C30;
}

/* Secondary Button */
.btn-secondary {
  background: transparent;
  color: #0F1419;
  border: 1px solid #CFD9DE;
  padding: 12px 24px;
  border-radius: 999px;
  font-weight: 700;
  transition: border-color 200ms ease;
  cursor: pointer;
}
```

### Cards

```css
.card {
  background: #FFFFFF;
  border: 1px solid #EFF3F4;
  border-radius: 16px;
  padding: 16px;
  box-shadow: none;
  transition: border-color 200ms ease;
  cursor: pointer;
}

.card:hover {
  border-color: #CFD9DE;
}
```

### Inputs

```css
.input {
  padding: 12px 16px;
  border: 1px solid #E2E8F0;
  border-radius: 999px;
  font-size: 16px;
  transition: border-color 200ms ease;
}

.input:focus {
  border-color: #1D9BF0;
  outline: none;
  box-shadow: 0 0 0 3px #E8F5FD;
}
```

### Modals

```css
.modal-overlay {
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
}

.modal {
  background: white;
  border-radius: 16px;
  padding: 32px;
  box-shadow: var(--shadow-lg);
  max-width: 500px;
  width: 90%;
}
```

---

## Style Guidelines

**Style:** Information Flow / Technical Workspace

**Keywords:** White canvas, system sans, compact feed, thin dividers, restrained blue, familiar navigation

**Best For:** Developer workspaces, technical feeds, research dashboards, publishing workflows

**Key Effects:** Small hover states, sticky header, visible focus rings, no gradients or decorative motion

### Page Pattern

**Pattern Name:** Real-Time / Operations Landing

- **Conversion Strategy:** For ops/security/iot products. Demo or sandbox link. Trust signals.
- **CTA Placement:** Primary CTA in nav + After metrics
- **Section Order:** 1. Hero (product + live preview or status), 2. Key metrics/indicators, 3. How it works, 4. CTA (Start trial / Contact)

---

## Motion

**Parallax Scroll** (Standard) — Trigger: scroll (continuous) | Duration: tied to scroll position | Easing: `linear (scrub)`

```js
gsap.utils.toArray('.parallax-layer').forEach((layer, i) => { gsap.to(layer, { yPercent: (i + 1) * -8, ease: 'none', scrollTrigger: { trigger: layer.parentElement, scrub: 0.5 } }); });
```

**Framework notes:** Layer count beyond 3-4 has diminishing visual return and multiplies scroll-listener cost

- ✅ Vary speed per layer (background slowest, foreground fastest) to sell the depth illusion
- ❌ Don't let parallax layers overflow their container; clip with overflow: hidden on the wrapper
- ⚡ Batch all layers under one ScrollTrigger container where possible instead of one per layer

---

## Anti-Patterns (Do NOT Use)

- ❌ Heavy chrome
- ❌ Slow loading

### Additional Forbidden Patterns

- ❌ **Emojis as icons** — Use SVG icons (Heroicons, Lucide, Simple Icons)
- ❌ **Missing cursor:pointer** — All clickable elements must have cursor:pointer
- ❌ **Layout-shifting hovers** — Avoid scale transforms that shift layout
- ❌ **Low contrast text** — Maintain 4.5:1 minimum contrast ratio
- ❌ **Instant state changes** — Always use transitions (150-300ms)
- ❌ **Invisible focus states** — Focus states must be visible for a11y

---

## Pre-Delivery Checklist

Before delivering any UI code, verify:

- [ ] No emojis used as icons (use SVG instead)
- [ ] All icons from consistent icon set (Heroicons/Lucide)
- [ ] `cursor-pointer` on all clickable elements
- [ ] Hover states with smooth transitions (150-300ms)
- [ ] Light mode: text contrast 4.5:1 minimum
- [ ] Focus states visible for keyboard navigation
- [ ] `prefers-reduced-motion` respected
- [ ] Responsive: 375px, 768px, 1024px, 1440px
- [ ] No content hidden behind fixed navbars
- [ ] No horizontal scroll on mobile

