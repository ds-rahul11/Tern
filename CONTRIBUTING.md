# Contributing to Tern

Thanks for helping. For anything larger than a small fix, please open an issue first so we can
agree on the approach.

## Set up

You need Node.js 18 or newer. There is nothing to install.

```sh
node tern.js --data /tmp/tern-dev   # a throwaway data folder keeps your own data safe
npm test
```

On Windows, use any empty folder for `--data`. Reload the browser after changing files in
`public/`; restart the server after changing files in `server/`.

## Layout

| Path                | What it holds |
|---------------------|---------------|
| `tern.js`           | Entry point |
| `server/`           | Local HTTP server, request sending, storage |
| `public/js/lib/`    | Logic with no DOM access: variables, request building, cURL, Postman, JSON |
| `public/js/ui/`     | Interface components |
| `public/js/app.js`  | Wires the interface together |
| `scripts/`          | Builds the standalone executables |
| `test/`             | Tests (`node:test`) |

## Ground rules

These are what make Tern what it is, so changes need to keep them:

- **No runtime dependencies** and no build step to run from source.
- **Nothing leaves the machine** except the requests the user sends: no telemetry, update checks,
  CDNs or remote fonts.
- **Never insert data as HTML.** Responses and imported files are untrusted; use the `h()` helper
  in `public/js/ui/dom.js`.
- **Secret values are never exported.**
- Keep it working on macOS, Windows and Linux.

## Pull requests

- Keep each one to a single change.
- Add or update tests for changes in `server/` or `public/js/lib/`.
- Run `npm test`. For interface changes, try them in a browser and attach a screenshot.
- Add a line to [CHANGELOG.md](CHANGELOG.md) if users would notice the change.
- Use made-up data in tests, screenshots and issues. Never include real tokens or hostnames.

By contributing, you agree that your work is licensed under the [MIT licence](LICENSE).
