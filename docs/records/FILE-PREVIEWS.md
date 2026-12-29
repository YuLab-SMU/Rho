# Reading a large figure and opening Office files

2026-12-29 · Chrome on macOS · Disposable local projects.

## A figure between Fit and full size

A reader wanted to inspect details in a 4252 × 5032 PNG. We drew a grid of
labelled cells at those dimensions and opened it in Studio. Fit used 544 × 644
pixels in the test pane. Actual size went straight to 4252 × 5032. The viewer
had no intermediate control. Its renderer knew the fitted scale, but the
toolbar knew only the selected mode.

The viewer now reports its painted scale. In the same pane, Fit showed 12.8%.
One press of + reached 16%. Typing 37.5 and pressing Enter painted 1595 × 1887
pixels. A Ctrl-wheel step reached 48.2%, with less than one source pixel of
drift under the pointer. Ordinary scrolling still moves through the image.
The narrow pane kept the percentage and both step buttons together.

The input accepts 1–800%, including decimals. Invalid entries and Escape
restore the last scale. The existing in-memory reading cache keeps a choice
for the same project, view and file version. Returning to the figure after
opening other files restored 33%. Fit returns to automatic sizing. The
[browser check](../../test/studio-server-feedback.test.mjs) draws a note at
200% and checks its coordinates at 50%. PDF and data-bound figure controls
remain separate.

## File content and limits

Before the change, the project browser listed WebP and TIFF files but capture
declined them. It also declined DOCX, XLSX and PPTX. File routing and the
media declaration now agree. The original bytes keep their version. The
tests and browser walkthrough used copies in disposable projects.

| Local sample | Observed in Studio |
| --- | --- |
| GIF, WebP, AVIF, BMP and ICO | The browser decoded each sample. |
| TIFF | The first page showed the same 190 × 136 chart as the other formats. |
| Word document from Pandoc | Headings, Chinese text and the three table rows appeared. |
| Two-sheet workbook | The value 42.5 stayed in C2 with B2 blank. Sheet selection changed pages. |
| Two-slide presentation from Pandoc | The next page showed the follow-up paragraph. |
| Broken DOCX | The view reported a read error and offered the local project folder. The text editor never opened. |

The local preview budget is 8 MiB. TIFF supports standard-orientation grayscale
and RGB strips at 8 or 16 bits per channel. The reader rejects images over
25 megapixels or 32,767 pixels per side. Office previews stop above 2,000
archive entries or 12 MiB of expanded preview XML. They show text and raw cell
values, omit graphics and exact layout, and never recalculate formulas.

Large previews carry a visible limit message. Word shows up to 4,000 paragraphs
and table cells. A worksheet shows up to 200 stored rows, 40 columns and
2,000 characters per cell. A slide shows up to 1,000 paragraphs. Remote binary
files still require a local copy. No Windows desktop build or installation was
verified in this run.

## Split panes and paired readers

[CI](https://github.com/YuLab-SMU/Rho/actions/runs/52536865043) passed on
Windows. Two Linux checks failed. The [static image check](../../test/answer-readability.test.mjs)
also failed locally because the toolbar hid the entire label in a split pane.
The compact toolbar now keeps the label and shows the table shortcut as an
icon with the same accessible name and tooltip.

The [paired PDF check](../../test/pdf-page-routing.test.mjs) timed out waiting
for a report tab on Linux. The timeout did not recur locally. With delayed
requests we observed that both the tab and the reader could still be mounting
when the check chose a fallback. The test now opens the report from Notes
and waits for its link. Both the ordinary and delayed runs passed. The local
rerun passed all 14 checks covering these paths, zoom, handoff and language.
