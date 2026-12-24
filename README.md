# A6

A local-first infinite canvas and **Em** — a thinking partner that talks and works on your board.
Your boards, notes, assets, and memory live as plain files in a folder you own (`~/Documents/A6`), with no account, no default telemetry, and a canvas that works before you sign in.

![A6 tour](docs/assets/a6-local.gif)

## Download (Mac)

[Download A6 for Apple Silicon Mac](https://github.com/A6California/A6-releases/releases/latest) (`.dmg`, M1+, macOS 13+).

1. Open the `.dmg`, drag **A6** to **Applications**, and open it.
2. Your first board opens automatically (stored in `~/Documents/A6`).
3. Open **Em** (or press `⌘,`) and click **Sign in with ChatGPT** — no API key needed. You can also connect OpenAI, OpenRouter, or a local OpenAI-compatible URL (Ollama / LM Studio) in **Settings → Em**.

Update anytime from inside the app via **A6 → Check for Updates…**.

## What you get

- **Canvas** — notes, documents, shapes, arrows, diagrams, and grid addresses (`E-6`) on an A6-owned infinite canvas.
- **Em** — talks with you and places or edits work directly on the board.
- **Plain-folder vault** — JSON boards, hashed assets, and Markdown/JSONL memory files (`memory/`); SQLite is a rebuildable index in OS app-data.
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

Open **Settings → Em → Memory**.

## Feedback & Security

- **Bug reports & feature requests:** [GitHub Issues](https://github.com/A6California/A6/issues)
- **Security vulnerabilities:** see [SECURITY.md](SECURITY.md) (GitHub Private Vulnerability Reporting or `espen.tuft@gmail.com`)
- **Code of conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
