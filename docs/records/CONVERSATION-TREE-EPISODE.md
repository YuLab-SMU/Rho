# Conversation tree navigation episode

Date: 2026-12-17. Owner: Rho browser shell.

## Question and observed project

Can the project sidebar make main conversations, child branches and deeper branches recognizable and let a researcher rename the labels without changing their Agent session identity? The existing Phosphate workflow validation project contains one root and two direct children. Its current child branch records both point to the root; the checked live view therefore has no grandchild to display. Titles in the starting screenshot were truncated and presented as a flat list.

## Change

The sidebar now builds a nested list from each recorded `parentId`. Rows mark `Main` or `Branch N`, offer a visible pencil, and support double-click/F2 editing. Enter and blur save the project-local title alias; Escape cancels. Disclosure state is stored per project in the browser tab and selected conversation ancestors open automatically. Missing parents stay visible as roots. Matching names never create a relationship.

## Evidence

- `npm run build:web` passed, including strict browser TypeScript compilation and Vite production build.
- `node --test test/conversation-navigation.test.mjs` passed 4/4 cases: multilevel ancestry with same-title independent roots, descendant-activity root ordering and stable sibling creation ordering, missing/cyclic/self parent retention, and all 32 allowed branch levels.
- The runtime bundle was served from `http://127.0.0.1:57881` after preserving the prior web directory. The served entry bytes matched the new build SHA-256 `50d2ebdb3d5c1c77992124beaa9e439f7ab77b1de53c66cbb286f7a540a4cc0f`; old asset files remained available. No Host, R session, or project files were restarted or modified for deployment.
- In the live Phosphate project, the sidebar displayed one Main and two Branch 1 rows, with connector indentation and visible edit pencils. The recorded IDs confirmed both branches were direct children of the root. Chinese title save on Enter and blur, F2 entry, Escape cancellation, reload persistence, fold/reopen, and selected Chinese Main/Branch labels were checked. Default and 390px sidebar screenshots were saved with the local deployment record.

## Limits observed

The live project does not contain a grandchild, so nested-grandchild visual presentation remains unobserved. Model checks reach 32 levels; the active browser project demonstrates only one child level. Rename persistence is a project-scoped local-storage alias for this browser origin; it does not edit backend conversation records or sync to another browser/device. Native IME candidate interaction was not separately exercised.
