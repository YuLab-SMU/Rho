---
name: rho-research-workbench
description: Organize a research study in Rho, from its question and work map through analysis records, evidence, review and next steps.
---

# Rho research workbench

Rho owns the project record. Use its existing notes, task map, work graph,
conversations, analysis runs, artifacts and review records as one workflow; do
not create a second project registry.

1. Read the project notes and `graph.read` overview. Check `task.map.read` before
   proposing a new structure. Preserve the study question and record unresolved
   assumptions as questions, not settled facts.
2. Put durable study aims and research ideas in the shared project notes with
   `notes.append`. Keep the question, data and method, choices, outputs and next
   steps distinct so later sessions can resume without a transcript.
3. Declare a compact `task.map` for the study. Use `group` for work areas,
   stable item IDs for tasks, `from` for real dependencies, and `next` only for
   intended upcoming steps. Keep each item tied to one inspectable deliverable.
4. Carry out tasks in Rho's native conversations and analysis sessions. Keep
   scripts and outputs in the project. A run record describes execution; it is
   not by itself a verified scientific result.
5. After checking an artifact, link its exact `{id, version}` to the matching
   task-map item. Preserve the distinction between execution, file presence,
   artifact integrity, domain checks and scientific interpretation.
6. Put interpretations and limitations in project notes or review records. Mark
   task-map lines as judgments when they are interpretations rather than recorded
   facts. Keep the source and version for each number or file visible.
7. Present provisional outputs for review one at a time. Only the person records
   a review decision; a successful run, integrity check or model statement does
   not confirm a scientific conclusion.
8. Update the map and notes at milestones. Mark superseded work as stale when its
   inputs change, retain the earlier evidence, and record the next concrete step.

The Research page is a view over these same Rho records. Use `Graph` for the
full project lineage and `Notes` for the shared research question and ideas.
