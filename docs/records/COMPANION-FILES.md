# Opening a file in two Studio windows

2026-12-16.

Can a person open a file from a detached Files pane while keeping the same
document open in the main window?

## Reproduction

In a disposable project in Chrome on macOS, we opened two Markdown notes and
popped Files out into a companion window. Clicking an open note left only the
file list on screen. Opening a new R Markdown file worked. Clicking either
note then left the new file on screen. Docking Files restored access.

The saved layout already contained the note. Studio tried to select its tab
in a window that did not render it. A second click could also be missed when
the last file request had the same ID.

## Change and replay

Each file click now selects a tab in the requesting window. The windows
distinguish a tab moved to a companion from a tab explicitly opened in both.
Reopening an existing view keeps its binding and the saved layout version.
Closing one of two tabs leaves the other open. Closing the last tab removes
the view and releases its window assignment.

In the [browser test](../../test/multi-window-studio.test.mjs), the main
window kept its selected note while the companion switched between both notes
and a new R Markdown file. Editing the note in the companion changed the
main preview. Closing and reopening the companion tab kept the unsaved text.
Undo from the main editor restored the original heading in the companion.
The file on disk stayed unchanged.

We also reopened Files from the main sidebar and checked both directions of
opening a document. Docking returned one tab per file. After the last tab
closed, a later open in the main window stayed there. In a separate replay,
both windows displayed the same CSV snapshot. An unsupported archive showed
a notice in the requesting window and the next note opened normally.

## Limits

One repeat completed the file checks but failed the browser error check
with `Cannot read properties of undefined (reading 'x')`. We kept that check
and added stack capture. The error did not recur in 10 fresh runs or 15 more
replays against the same disposable project. Its cause remains unknown.

These checks used one browser profile and one local workspace. They covered
sequential edits across the two windows. Simultaneous typing and browser
crash recovery were outside this replay.
