# Install and open a project

Use Rho on your machine to open a project in the browser. You can try the
bundled example without configuring an Agent. For an existing project,
check the [upgrade and backup instructions](https://github.com/YuLab-SMU/Rho/blob/main/README.md#upgrading-an-existing-notebook)
before opening it with a newer version.

## Requirements

| Requirement | What Rho needs |
| --- | --- |
| Node | 22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x. Use a build with the built-in SQLite module. |
| R | Only for R work. The service, documents, readers and saved results work without R; a missing `Rscript` reports an unknown dependency probe instead of pretending. |
| R packages | Yours to install. Rho does not install project packages implicitly. |
| Agent client | Rho's Agent panel drives your own Claude Code or Codex. DeepSeek Harness can connect as an external Agent through the [dsh-rho plugin](/reference/deepseek-harness). |
| Python | Required for Python cells and for file locking on platforms that use Python for it. |

The npm package selects a Core for macOS arm64, Linux arm64 or x64, or
Windows x64. Keep optional dependencies enabled. See the
[installation reference](/reference/headless#install-and-start) for details.

## Or ask your Agent

Paste this into Claude Code or Codex:

> Read https://yulab-smu.top/Rho/doc/setup.md and follow its steps to install and configure Rho for me.

Read the [setup steps](https://yulab-smu.top/Rho/doc/setup.html) first if you like. On Windows run
the [PowerShell checks](https://yulab-smu.top/Rho/doc/setup.html#on-windows) before installing. Your Agent
checks the machine and looks for an existing service. It then completes the remaining
steps, including the Skill and a connection to the example project.

## Install from npm

```sh
npm install -g @rho-workspace/rho
```

If the global install fails with `EACCES`, check that your npm prefix is writable.
You can also start the example with `npx @rho-workspace/rho`.

## Start the service

```sh
rho
```

For a fresh installation the current default project root is `~/.rho`.
Run `rho paths` to see the platform state folder. A first start copies the
example project and prints the address and both folders. For an existing service,
keep its original projects and state folders. To choose the folders explicitly, run

```sh
rho --root /absolute/projects --state-dir /absolute/service-state
```

To work on a folder you already have, `rho open` in it (or `rho open <folder>`) starts Rho in the
background when it is not running and opens that folder in your browser, where it is.

Create the projects directory first. Keep service state outside it, so a project stays an
ordinary folder. Add `--background` to either start to get your terminal back once Rho is ready;
its output then goes to `rho.log` in the state folder. `rho --status` says whether it runs, at
which address and how it last ended, and `rho --stop` stops it in order. On Windows the command
is `rho.cmd`. Startup prints the loopback URL and the location of the connection file — never
the credential. Opening that URL in a browser on the same machine is the access: a same-origin
request from loopback is answered as the local person, with no link, no code and no expiry.

A one-time link is available when a tab must be narrower or must expire:

```sh
rho --pair
```

That link is a credential with a five-minute window and a single use.

## Open the example project

A new state copies the bundled `assets/example/bike-share-demand` project into your projects folder once, as an
ordinary editable project. Open it, then ask the Agent a question about one of its figures or a
selected row of a result table.

## Use DeepSeek Harness

The [dsh-rho plugin](/reference/deepseek-harness) connects Harness to an existing
Rho project. Its **Rho** tab and sidebar entry open the complete Rho in Harness
Desktop's Browser pane; Web Harness uses a separate browser window. Analyse in the
shared Notebook, inspect a result in Rho, then copy a selected-row question back
to the same Harness conversation. The guide covers the adapter, project grants,
installation, upgrades and connection recovery.

## What to read next

- [Documentation guide](/reference/guide) — find the right instructions for your task.
- [Headless backend](/reference/headless) — HTTP, SSE, Agent adapters, persistence and budgets.
- [Architecture](/concepts/architecture) — which repository owns what.
- [Status](/reference/status) — what has been checked, what is limited, and what remains open.
- [Troubleshooting by evidence](/records/ci-episode) — the CI episode records the install failures
  that were actually hit, with the fix that worked.
