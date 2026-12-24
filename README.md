# A6

A local-first infinite canvas and **Em** — a thinking partner that talks and works on your board.
Your boards, notes, assets, and memory live as plain files in a folder you own (`~/Documents/A6`), with no account, no default telemetry, and a canvas that works before you sign in.

![A6 tour](docs/assets/a6-local.gif)

## Download (Mac)

[Download A6 for Apple Silicon Mac](https://github.com/A6California/A6-releases/releases/latest) (`.dmg`, macOS 13+).

1. Open the `.dmg`, drag **A6** to **Applications**, and open it.
2. Your first board opens automatically (stored in `~/Documents/A6`).
3. Open **Em** (or press `⌘,`) and click **Sign in with ChatGPT** — no API key needed. You can also connect OpenRouter, OpenAI, or a local OpenAI-compatible URL (Ollama / LM Studio) in **Settings → Em**.

Update anytime from inside the app via **A6 → Check for Updates…**.

## Run from source

Requires [Node.js](https://nodejs.org/) 22 or 24 (see `.nvmrc`).

```bash
git clone https://github.com/A6California/A6.git
cd A6
npm install
npx a6 init ~/Documents/A6
npx a6 serve --vault ~/Documents/A6
```

`a6 serve` binds **127.0.0.1:7340** and opens `http://127.0.0.1:7340/` (Home, with `/home` as Inbox; set `A6_NO_BROWSER=1` to skip opening a tab). From the same checkout:

- `npm run desktop` — open the Electron window over the same server
- `npx a6 doctor --vault ~/Documents/A6` — check vault health (`--rebuild` restores the SQLite index)
- `npx a6 memory ls --vault ~/Documents/A6` — inspect what Em remembers

## What you get

- **Canvas** — notes, documents, shapes, arrows, and grid addresses (`E-6`) on an A6-owned infinite canvas.
- **Em** — talks with you and places or edits work directly on the board.
- **Plain-folder vault** — JSON boards, hashed assets, and Markdown/JSONL memory files (`memory/`); SQLite is a rebuildable index in OS app-data (`npx a6 doctor --rebuild`).
- **Your models** — sign in with your ChatGPT plan, or connect OpenAI, OpenRouter, or a local OpenAI-compatible URL (Ollama / LM Studio). A6 never bills inference or ships keys.

## FAQ

**Do I need an account or API key?**

No — the canvas works immediately. Sign in with ChatGPT or add a provider key in **Settings → Em** when you want Em.

**Where do files live?**

In your vault folder (`~/Documents/A6`). Model keys and ChatGPT session tokens stay in OS app-data (`secrets.toml`, `chatgpt.json`), never in the vault.

**Is there telemetry?**

None by default. Out of the box, outbound calls only go to the model provider you choose, web pages Em fetches when asked, and GitHub Releases when you click **Check for Updates…**.

**Can Em run shell commands on my disk?**

No — filesystem and host shell tools are off (`canvas_bash` only runs over an in-memory copy of your vault text).

**How do I see or delete what Em remembers?**

Open **Settings → Em → Memory**, or run `npx a6 memory ls|rm`.

## Docs

- [Using A6](docs/USAGE.md) — surfaces, tools, shortcuts
- [Desktop](docs/DESKTOP.md) — Mac app host, signing, updates
- [Architecture](docs/ARCHITECTURE.md) — vault vs app-data, local runtime, Em
- [MCP](docs/MCP.md) — connecting external agents to open boards
- [Security](SECURITY.md) — localhost isolation, keys, reporting
- [Contributing](CONTRIBUTING.md) — dev loop, verification, PR rules
- [Code of conduct](CODE_OF_CONDUCT.md)

## License

Apache-2.0 — see [LICENSE](LICENSE), [NOTICE](NOTICE), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
