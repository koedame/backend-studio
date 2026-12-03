# Security Policy

## Reporting a vulnerability

Please report security problems privately through
[GitHub's private vulnerability reporting](https://github.com/koedame/backend-studio/security/advisories/new).
Do not open a public issue for them.

We will reply within 7 days to confirm that we received your report, and keep you updated until it is fixed.

## Supported versions

Only the latest released version receives security fixes.

## What counts as a vulnerability

Backend Studio runs in your VS Code and handles database credentials, table contents and `docker` operations. These are vulnerabilities:

- A way to make the extension write to a database, change a schema, or run a `docker` operation other than `start`, `stop` and `restart` on a container of the open project.
- A way to get a database password, connection URL or environment value into the webview, or out of the machine, without the user turning on a network feature.
- A way to connect without the TLS or SSH host-key verification the connection is configured for, or to make a verified connection fall back silently to an unverified one.
- A way for a project's files, a database row or a container log to run a script in the webview or make the extension connect, run `docker` or show environment values in a workspace the user has not trusted.
- A way to make the extension send data to a host that is not listed in the README's "Network access and privacy" table.
- A flaw in a dependency that the extension really ships and uses.

A screen that shows a wrong value, or a database engine that is not supported yet, is not a vulnerability.
