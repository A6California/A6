# Install A6 for Mac

A6 is built for Apple Silicon Macs (M1 or later) on macOS 13 or newer. Public releases are Developer ID signed and notarized by Apple — no Node, Terminal, or account is required.

## Download and install

1. Open the `.dmg` file and drag **A6** into **Applications**. (Alternatively, unzip `*-arm64-mac.zip` and move `A6.app` into **Applications**.)
2. Open **A6** from **Applications**.
3. Your boards and notes live as plain files in `~/Documents/A6`. Model keys and ChatGPT session tokens stay in `~/Library/Application Support/a6/`, never in the vault.

If you were previously running `a6 serve` from a source checkout, stop that server first: A6 attaches to port `7340` when something is already listening there.

## Connect Em

The canvas works immediately without an account or API key. When you want to work with Em, open **Em** (or press `⌘,`):

- **Sign in with ChatGPT** — use your existing ChatGPT plan with no API key.
- Or add an **OpenAI** key, an **OpenRouter** key, or a **local OpenAI-compatible URL** (Ollama / LM Studio) in **Settings → Em**.

## Updates

Choose **A6 → Check for Updates…** inside the app. A6 downloads the latest signed release, verifies it against `SHA256SUMS.txt`, replaces the app, and reopens without touching your vault or keys.

## Optional checksum verification

From the folder where you downloaded the files:

```bash
shasum -a 256 -c SHA256SUMS.txt
```

## Help, feedback, and security

- Overview and docs: https://github.com/A6California/A6
- Bug reports and feature requests: https://github.com/A6California/A6/issues
- Security reporting: https://github.com/A6California/A6/blob/main/SECURITY.md
