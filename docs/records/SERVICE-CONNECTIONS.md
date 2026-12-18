# Selecting a running Rho service

2026-12-18.

Can setup reconnect to an existing project and can a plugin command change only
the intended service when two copies of Rho are running?

## Restarting a service

An older installation can store its projects outside the current default
folder. Restarting with just its state directory loses that choice. We kept
both `--root` and `--state-dir` for those restarts and used the connection
file reported at startup. For a running service, `rho --status` identified
the state folder and log without another start.

We started, checked, granted session access, connected, stopped and restarted
with three layouts. We tried the platform defaults, `~/Rho/projects` paired
with `~/Rho/state`, and a custom projects path containing spaces paired with
`~/.rho-service`. Each service answered HTTP 200. The original project file
was unchanged after restart.

## Managing the same plugin in two services

We installed the same test plugin in the platform and legacy services. Before
the fix, an empty `--connection` let `plugin disable` change the platform
service. A missing directory named by `RHO_STATE_DIR` let it change the
legacy service.

With the [selection rules](../THIRD-PARTY-PLUGINS.md) in place, both copies
stayed enabled when an explicit target was empty or missing, or when the
platform file denied read access. A valid flag took precedence over the
environment. With both unset, removing the platform connection file selected
the legacy service. Invalid JSON stopped the command.

These checks used temporary homes on macOS with Node.js 22.22.3 and the built
CLI. All 23 focused tests and 16 contract tests passed locally. We did not
change an existing Agent client configuration or run these checks locally on
Linux or Windows.
