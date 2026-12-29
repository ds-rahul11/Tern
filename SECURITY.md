# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: the repository's
**Security** tab → **Report a vulnerability**. Include the steps to reproduce and the version or
commit. This is a volunteer project, so there is no guaranteed response time.

Only the latest release receives fixes.

## Security model

Tern's server can send requests to anything your computer can reach, so it restricts who may
use it:

- It listens on `127.0.0.1` only, not on your network.
- It checks the `Host` header (against DNS rebinding) and the `Origin` header.
- API calls need a token that other websites cannot read.
- HTML responses are previewed in a sandbox with scripts and remote resources blocked.
- Credentials headers are removed when a redirect goes to a different origin.

## Known limitations

- **Other local programs and users are trusted.** The token is part of the page served at `/`,
  so anything that can connect to `127.0.0.1` on your computer, including another user logged in
  to it, can get the token, read your saved data and send requests. Do not run Tern on a shared
  machine.
- **Data is not encrypted** at rest (`~/.tern`), including secret variables and history.
- **Turning off TLS verification** for a request allows the connection to be intercepted.
