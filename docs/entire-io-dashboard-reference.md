# entire.io dashboard reference

Date inspected: 2026-08-25

This document records the current entire.io repository dashboard patterns that inform entire-view's local, single-project adaptation. It is a behavioral and layout reference, not a requirement to reproduce hosted-only features.

## Shell

- Desktop uses a 272px collapsible left sidebar and a 52px top bar.
- The sidebar combines global navigation, repository identity, and repository destinations.
- The top bar uses compact breadcrumbs and keeps page identity separate from the page's main heading.
- Content generally uses 24px outer spacing, compact 32-36px controls, 48px list rows, thin borders, restrained radius, and flat surfaces.
- Detail pages use a wide primary column and a roughly 288-296px sticky context sidebar.

For entire-view, the repository selector and global/account navigation become a fixed Project identity with Overview, Analytics, Commits, Sessions, and Info.

## Overview

The hosted overview contains repository identity and repository actions; latest commit; a time-windowed activity chart split by agent/manual source; About, Recent changes, and Contributing summaries; and contributor activity.

The local adaptation keeps only deterministic repository data. GitHub stars, hosted clone controls, and cloud-generated summaries are omitted. README introduction and recent commit subjects provide local About and Recent changes content.

## Analytics

The hosted analytics page uses a short activity summary and date-period controls; four headline metric cards; a primary token-usage chart; secondary input/output/ratio metrics; contributor usage breakdown; and paired charts for peak hours, weekday patterns, session depth, and velocity.

The local adaptation follows this composition but includes only metrics that can be derived honestly from local git and Entire data. Pull-request and hosted identity metrics are excluded. Estimated token values must be labeled.

## Commits

The hosted commit list has a search field, filters, branch selector, date-grouped 48px rows, and compact right-aligned metadata for checkpoints, line changes, files, and author.

Commit detail contains title, branch, SHA, and a diff action; commit metadata; checkpoint sections containing session activity; prompts and collapsed response/tool-call controls; and a context sidebar with activity, changes, and token summaries.

The local adaptation includes all commits on the selected branch, not only Entire-linked commits. Commits may relate to multiple checkpoints.

## Sessions

The hosted session list is searchable, filterable by branch/author/agent/model, grouped by date, and centered on logical sessions rather than checkpoint-local records. Rows show title, agent, model, and checkpoint count.

Session detail contains a title and compact metadata line; a chronological prompt/response/tool/checkpoint/commit timeline; collapsible tool-call groups; checkpoint and event filters in a right sidebar; and aggregate duration, changes, and token context.

The local adaptation adds live sessions at the top and joins committed data by exact session ID. It does not support hosted sharing or editable generated titles.

## Diff viewer

The hosted diff viewer is a full-viewport dialog with searchable file tree; resizable file-tree pane; unified and split modes; optional line wrapping; collapsible files; and per-file change totals and copy-path actions.

The same viewer should serve commit and session contexts in entire-view.

## Responsive behavior

- Desktop sidebar becomes an off-canvas menu on narrow screens.
- Breadcrumbs collapse to project identity and a compact navigation control.
- Right-side detail context moves into a sheet opened from the page header.
- Timelines become one column with full-width cards and reduced metadata.
- Diff viewing becomes full-screen.
- Primary actions remain at the top while headings and long identifiers truncate rather than forcing horizontal page overflow.

## Visual adaptation

entire.io currently uses a light neutral system with system sans typography, thin gray borders, compact controls, and sparse cyan agent accents.

entire-view adopts the layout, density, hierarchy, and responsive behavior, but retains its dark-first palette and semantic live/idle/committed colors. Effects remain restrained: flat surfaces, subtle borders, minimal glow, and color used primarily for status and agent identity.
