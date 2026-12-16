# Rho Skills

Rho has several Skill namespaces. A namespace is determined by its owner and
lifecycle, never by the fact that its file happens to be named `SKILL.md`.

| Kind | Canonical source | Owner | Mutable | Read path |
| --- | --- | --- | --- | --- |
| Integration | `skills/rho/SKILL.md` | Rho | Released with the package | `rho --install-skill` copies it to an Agent's own Skill folder |
| Operation | `skills/rho/operations/*/SKILL.md` and selected plugin packages | Rho or Rho-plugins | No | `skill.list` + `skill.read`, or `rho_index` + `rho_resolve` |
| Project | `<project>/.claude/skills/<name>/SKILL.md` | The project and person | Yes | `skills.list` + `skills.read`, with `skills.change` and `skills.undo` for writes |
| Server | A configured server's Skill files | The server alias | Yes, outside Rho | `kernel.servers` + `kernel.server.skill` |
| Agent-local | `~/.claude/skills`, `~/.codex` and the selected Agent's own folders | The Agent user | Yes, outside Rho | The Agent's native loader; `rho --install-skill` writes the Rho copy |
| Extension | A third-party `rho-plugin.json` package | The package owner | Digest-bound package | `extension.describe` + `extension.content` |

`skill.*` names immutable application and provider guidance. `skills.*` names
the mutable project Skill store. They are different operation families with
different owners, write rules and evidence. The installed integration Skill is
not returned by `skill.list` because it is read before a project connection
exists.

Every immutable operation Skill has YAML frontmatter with a lowercase
hyphenated `name`, a one-line `description`, an H1 title and instructions an
Agent can follow in a fresh session. Its public id uses the dot form such as
`rho.studio-layout`; its file stem and frontmatter name use the hyphen form
`rho-studio-layout`. The declaration keeps machine-readable intent, required
operations, examples, failure recipes and verification. The body is loaded
from the neighboring file and its digest is served with the metadata.

`rho.research-workbench` is the first-party research workflow over Rho's shared
project notes, task map, work graph, run records and review state. It does not
own a parallel project registry or duplicate Rho's execution records.

The selected Rho-plugins packages use the same layout under each package's
`skills/` directory. Their `SKILL.md` files are included in the npm package and
loaded at runtime. A build or package check fails when a declared Skill is not
shipped or its body and digest disagree.

Operation responses expose `kind: operation`, `mutable: false`, the owner,
canonical source path and both discovery routes. Layered connections receive
only the references required by the selected operation, so an Agent should
resolve the operation and read its returned Skill instead of assuming that
`skill.list` is available.

Project Skill responses expose `kind: project`, `mutable: true` and their
`.claude/skills/<name>/SKILL.md` source. They record the person's methods and
evidence. A project Skill grants no operation authority.

Server Skill responses expose `kind: server`, the server alias as `owner`,
`mutable: true`, the actual `source` and `path`, and `access.list`/`access.read`
for `kernel.servers` and `kernel.server.skill`. `kernel.server.skill` returns
the same identity with the bounded file text. Rho does not write the server
file.

The `rho --install-skill` result exposes an Agent-local record with
`kind: agent-local`, `owner: agent`, `mutable: true`, the package `source`, the
native loader routes and the target `dir` plus copied `files`. The Agent reads
that directory through its own loader. Rho writes it only through the explicit
install command.

To add an operation Skill, create its `SKILL.md` beside the owning module, bind
that module to `readSkillFile(new URL('../skills/<name>/SKILL.md', import.meta.url))`,
add the declaration and operation routing, then run the owner build, Skill source
tests, layered discovery checks and package check.
