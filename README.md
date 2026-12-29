# Tern

*A small bird that carries messages.*

Tern is a lightweight, local alternative to Postman. One script starts a small server on your
machine and opens the app in your browser. No account, no hosting, no telemetry, and nothing
leaves your machine except the requests you send.

![Tern showing a collection, a request and its JSON response](docs/screenshot.png)

- **No dependencies**: plain Node.js and browser JavaScript, with no build step to run it.
- **No CORS limits**: the local server sends your requests, so `localhost`, internal hosts and
  self-signed HTTPS all work.
- **Your data stays on your disk**, in one folder you can back up or delete.

## Quick start

With [Node.js](https://nodejs.org) 18 or newer, from a copy of this repository:

```sh
node tern.js
```

There is nothing to `npm install`. Your browser opens at `http://127.0.0.1:7717`.
Press Ctrl+C in the terminal to stop.

You can also use a start script:

| System                 | Script                                          |
|------------------------|-------------------------------------------------|
| macOS, Linux, Git Bash | `./run.sh` (uses Node, or else a built executable) |
| macOS                  | double-click `start.command`                    |
| Linux                  | `./start.sh`                                    |
| Windows                | double-click `start.bat`                        |

### Options

| Option         | Meaning                                              |
|----------------|------------------------------------------------------|
| `--port <n>`   | Port to listen on (default 7717, or the next free one) |
| `--data <dir>` | Data folder (default `~/.tern`, or `TERN_HOME`)      |
| `--no-open`    | Do not open the browser                              |

## Standalone executables

These run without Node.js. Build them on a Mac with `npm run build` (needs network access to
download Node.js and the build tools); the results are written to `dist/`.

| System                          | File                                                     | Run |
|---------------------------------|----------------------------------------------------------|-----|
| macOS, Apple silicon and Intel  | `tern-macos-universal.tar.gz`                            | unpack, run `tern` |
| Windows x64                     | `tern-windows-x64.zip`                                   | unzip, double-click `tern.exe` |
| Linux x64 / arm64 (glibc)       | `tern-linux-x64.tar.gz`, `tern-linux-arm64.tar.gz`       | unpack, `./tern` |
| Any system with Node.js 18+     | `tern.cjs` (a single file)                               | `node tern.cjs` |

The executables are not signed with a developer certificate. On macOS, if a downloaded copy is
blocked, run `xattr -d com.apple.quarantine tern`, or allow it in System Settings → Privacy &
Security. On Windows, if SmartScreen asks, choose *More info → Run anyway*.

## Features

- **Requests**: all methods, query params, headers, JSON / text / XML / form / multipart / file
  bodies, and Basic, Bearer and API key auth. The *Settings* tab sets a timeout (default 30 s),
  the redirect limit (default 10) and whether to verify TLS certificates.
- **Responses**: pretty JSON, raw, HTML preview, images, headers, cookies, timing and the
  redirect chain.
- **Chaining**: the *Extract* tab saves values from a response (JSON path, header, cookie or
  status) into environment variables, e.g. a login token used as `{{token}}` in the next request.
- **Organisation**: collections and folders (drag to move), environments with `{{variables}}`
  (coloured in every field, and suggested as you type `{{`), history, and tabs that survive
  restarts.
- **Command palette**: search saved requests and commands.
- **Appearance**: light, dark or system theme; response below or beside the request.
- **Import / export**: Postman Collection v2.1, Postman environments (values of *secret*
  variables are never exported) and cURL (paste into the URL box). You can also drop files onto
  the window. *Copy cURL* gives a command for bash, zsh or PowerShell 7.3+, and "secrets hidden"
  swaps secret variables for shell variables.

### Keyboard shortcuts

| Keys (⌘ on macOS, Ctrl elsewhere) | Action |
|-----------------------------------|--------|
| ⌘/Ctrl + Enter                    | Send the request |
| ⌘/Ctrl + S                        | Save |
| ⌘/Ctrl + K                        | Search requests and commands |
| Alt + T                           | New tab |
| Alt + W                           | Close tab |

## Your data and security

Everything is stored in `~/.tern`. It is **not encrypted**: secret variables, saved credentials
and history are plain text on your disk. Marking a variable *secret* masks it on screen and keeps
it out of environment exports. Credentials typed directly into a request *are* included in
collection exports, so use `{{variables}}` for anything you plan to share.

The server listens on `127.0.0.1` only and rejects requests from other websites. It does **not**
protect against other programs or other users on the same computer, so do not run Tern on a
shared machine. See [SECURITY.md](SECURITY.md).

## Limitations

- No Postman pre-request or test scripts (you are warned on import).
- No OAuth flows, WebSockets or HTTP/2.
- System proxy settings are not used.
- Responses are capped at 50 MB.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md),
and please follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). The standalone executables also contain Node.js, which has its own licence
(included in each archive as `NODE-LICENSE.txt`).

Tern is an independent project, not affiliated with or endorsed by Postman, Inc.
