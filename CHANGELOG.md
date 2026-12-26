# Changelog

## 0.1.1 — 2026-12-26

- Fixed sidebar matching to use the child slots on the actual root sidebar registration. The initial build looked for `sidebar.panellist` on the root entry, but the shipped package declares it on a nested icon factory, so no listener was attached in DSH.
- Updated both mock sidebar fixtures to the installed registration shape and added a regression case for the mistaken root-slot filter.
- No `engines.dsh` requirement is declared; the runtime still checks the target interface before attaching.

## 0.1.0

- Initial implementation: remembers manual pin/unpin choices in browser `localStorage`, replaying them into the sidebar's existing in-memory store without replacing the official UI.
- Known issue: the initial sidebar candidate filter was incorrect against the shipped DSH entry schema. Use 0.1.1 or later.
