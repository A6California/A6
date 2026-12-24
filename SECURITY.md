# Security

A6 is a single-user app on your machine. Treat the vault as private files and treat model keys as secrets.

## Network

`a6 serve` binds **127.0.0.1:7340**. It does not listen on LAN or the public internet. Do not proxy it to the world without your own auth.

There is no login on the local runtime, so it checks who is asking instead (`src/runtime/origin-guard.js`):

- **It answers only at its own address.** A request whose `Host` is not `127.0.0.1`, `localhost` or `[::1]` gets 421. This stops a website that re-points its own name at your machine (DNS rebinding) from reading your boards.
- **It takes changes only from its own page.** A write that carries an `Origin` must come from the same host and port it is addressed to. Another website gets 403, and so does a page on another local port (a dev server, a notebook). Tools that send no `Origin` (the CLI, curl, an MCP client) are allowed: anything that can run a program on your machine can already read the vault.
- **No other site can put A6 in a frame.**

No A6 account is needed. Signing in with ChatGPT uses OAuth with PKCE on a loopback redirect.

## Keys

Model keys live in OS app-data (`secrets.toml`), and the ChatGPT sign-in beside it (`chatgpt.json`) — **never in the vault**. Both files are readable by your account only (mode 600, in a 700 folder). No backup copy is kept, so a key you remove is gone from disk. The vault is meant to be zipped and `git init`’d.

Optional environment overrides (not required):

- `A6_OPENROUTER_API_KEY`
- `A6_BASE_URL` (OpenAI-compatible, including Ollama / LM Studio)

A local model address must be a plain `http://` or `https://` URL. Em sends it your prompts, never your OpenRouter key.

Never put secrets in `VITE_*` variables. Those are bundled into the browser.

A6 does not ship production keys. Install does not ask for a key; Em stays quiet until you sign in with ChatGPT or add a key in Settings → Em.

## Vault

Unix umask and folder permissions apply. Do not share a vault that contains unpublished work. `git init` is a backup, not encryption.

A vault someone else gives you is read as untrusted:

- **Text.** Rich text in notes, text and documents is cleaned before it is shown (`src/canvas-engine/utils/sanitizeRichHtml.js`): only the tags and attributes the editor writes are kept, so stored markup cannot run script.
- **Pictures.** Images are content-addressed (`assets/{sha256}`), and only hash-named files are served. A stored SVG is served so that it cannot run script or load anything when opened on its own. The runtime rejects `data:` image URLs on save.
- **Files.** A6 never writes through a link placed in the vault, and a board id cannot point outside it.

Still worth knowing: a vault can carry saved skills and schedules for Em (`memory/skills.jsonl`, `.a6/schedules.json`). Open a vault only from someone you trust.

## Em tools

Filesystem and shell tools are **off**. Em cannot `rm` your disk from a sticky note. `canvas_bash` is a simulated shell over an in-memory copy of the vault's text, with no host files and no network.

Em reads web pages, so assume a page can try to steer it. What limits the damage:

- Em asks before deleting several of your items.
- **Capture pages** (off by default; enable in **Settings → Experimental**) opens pages in a separate browser, in Chromium's sandbox where the system allows it. It refuses addresses on this machine and on your local network.
- A picture from another site in an Em reply is shown as a link, not loaded.

`a6 memory ls|rm|export` is how *you* read and delete what Em remembers.

## Telemetry

None by default. Out of the box, outbound calls go to the model provider you configure, to the web when Em searches or captures a page for you, and to GitHub Releases when you choose **A6 → Check for Updates…**. A diagram shape loads the Mermaid library from `cdn.jsdelivr.net` (version-pinned, checked by hash) the first time one is drawn.

## FAQ

**Does `a6 serve` listen on the LAN?**
No. It binds `127.0.0.1:7340` only, and refuses requests addressed to any other name.

**Where do I put a model key?**
Settings → Em, or `A6_OPENROUTER_API_KEY` / `A6_BASE_URL` in the process environment. Never in the vault, never in `VITE_*`.

**How do I check the vault?**
`a6 doctor`. `--rebuild` regenerates the SQLite index from files. `--gc` only removes unused hashed assets.

**Can Em delete my files?**
No. Shell and filesystem tools are off.

## Reporting

Please report security vulnerabilities privately via [GitHub Private Vulnerability Reporting](https://github.com/A6California/A6/security/advisories/new) or by emailing **espen.tuft@gmail.com**. Do not attach vaults or keys.

Public GitHub issues are fine for non-sensitive hardening ideas or bugs you are comfortable discussing publicly.
