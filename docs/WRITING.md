# Notes, Zotero citations and the final manuscript

Project Notes and Markdown files use the same Documents buffer as the other views of each file. Notes save automatically; an ordinary Markdown document exposes its existing Save control. Edits, citation insertion and undo go through the Documents owner.

## Cite a local Zotero record

1. Keep Zotero and its Zotero MCP plugin running. The default endpoint is `http://127.0.0.1:23120/mcp`.
2. Open **Notes**, or open a Markdown file in the workspace, and choose **Cite**. This opens the editable document and the reference panel.
3. Search by title, author, DOI or keyword. Select one or more records and an installed CSL citation style.
4. Place the editor cursor where the text belongs, then choose **Insert citation** or **Insert bibliography**. Bibliographies start on a separate Markdown block; a References heading is added if needed.
5. Use the normal editor undo to revert an insertion. Project Notes saves the resulting text automatically.

Inserted citations are formatted plain text. They are not Zotero Word fields, and later edits or a change of style do not automatically renumber or regenerate earlier insertions. Review Zotero metadata and the formatted output before submission. Bibliography insertion formats the currently selected records and inserts at the cursor; it does not collect every earlier citation or update an existing list.

The service reads and formats library data; these operations do not modify Zotero. They are available to the local browser, outside paired-browser and Agent grants. The endpoint can be set through `RHO_ZOTERO_MCP_URL`; it must remain an HTTP loopback URL with the `/mcp` path. Requests time out after 8 seconds, responses are limited to 2 MiB, and formatted text is limited to 32,000 characters. Oversized content reports an error rather than silently truncating the bibliography. A request can select up to 100 records; select fewer if formatting exceeds the text limit.

## Keep the final manuscript in reach

1. In **Files**, choose **Manuscript**.
2. Use **Select final manuscript** to choose the current final draft from the project or an attached source folder. The selection is saved per project and survives reloads.
3. Choose **Open in workspace**. The status card shows disk availability, modification time and size, alongside any shared draft version and unsaved changes.
4. When the card or selected document is open, Rho checks its status about every 3 seconds. Existing text documents follow disk changes through Documents: clean buffers adopt changes, disjoint edits can merge, and overlapping unsaved text stays protected. Saving an overlapping edit reports the conflict and retains the draft.
5. If the file is moved or deleted, the selection remains visible with a missing/unavailable status. Restore the file or choose its new location. Clearing the selection does not delete the file.

Markdown/text manuscripts use the shared editor. Word, PDF and other binary files retain their existing viewers or native editing flow; their disk status is tracked, but this feature does not add a Word document editor or Zotero field synchronization. The selected path is an explicit final-draft pointer, not an automatic choice based on a filename.

## Recursive work and writing

The Research branches tree nests children beneath their parents. A child can create further children up to the configured maximum of 32 levels. Select a settled source message and use **Create child conversation** within the branch you want to extend. Context snapshots, explicit parent synchronization and reviewed result handoffs are described in [Recursive conversation branches](CONVERSATION-BRANCHES.md). Project files and live notebooks remain shared across branches.

The local interface adds English and Simplified Chinese labels for the writing controls through **Settings & tools > Language / 语言**. Language changes preserve user document text and bibliographic titles.

## Observed verification

The Windows local composition passed 24 focused application tests (branches including grandchildren, manuscript state/scope, Zotero transport/contracts, Research browser flow and Documents undo), plus 8 Markdown owner tests. Builds passed for service, Markdown and Web. In a disposable Chrome project, local Zotero search returned 54 phosphate records and 28 installed styles; an APA citation and bibliography were inserted into Notes, automatically saved and rendered with separate blocks. Browser checks also covered disk-content following, overlapping-draft protection, missing-file state, persisted manuscript selection, language switching and a narrow viewport. These checks establish application behavior within that composition; manuscript correctness still depends on the underlying research and reference metadata.
