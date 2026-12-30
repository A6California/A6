# Environment variables

`.env.example` is the source of truth. It lists every env var the code reads, by name, with a one-line comment. It never holds a value.

`npm run check:env` runs in CI. It fails when code reads a name that `.env.example` does not list. It reads the files git tracks and new files git does not ignore, so gitignored output such as `tmp-appdata/` from a Playwright run is not checked.

## Rules

- **Names only.** Commit names and comments. Never commit a value.
- **Prefix `A6_`** for new A6-local settings. Shared server code may keep hosted names (`MUSE_*`).
- **`VITE_*` is public.** Vite bundles it into the browser. Use it only for on/off switches. Never for a key.
- **Keys go in Settings.** Settings writes them to OS app-data. Never put a key in the vault folder.
- **Our LLM calls go through OpenRouter.** A6 development keeps no direct provider key of ours (Gemini, OpenAI, Anthropic, GLM, ...) in env, CI, or dev. Our model key is `A6_OPENROUTER_API_KEY` / `OPENROUTER_API_KEY`; `A6_BASE_URL` points at a local Ollama or LM Studio.
- **Default model.** An empty Preferred model means `openai/gpt-6-luna` on OpenRouter. Settings has no Gemini key field, and saving keys deletes an old `gemini_api_key` (`src/runtime/keys.js`).
- **Users may bring their own keys (BYOK).** Settings may store a user's own provider key and call that provider directly. The key comes from Settings (OS app-data), never from a provider env name. That code lives under `BYOK_PATHS` in `scripts/check-llm-providers.mjs` (or any `byok/` folder).
- **Sign in with ChatGPT.** Settings → Em can sign the person in to their own ChatGPT account, and Em then runs on their plan's allowance. Settings → Em → **Em runs on** picks between the ChatGPT plan, OpenRouter and a local model when more than one is set up (`provider` in `secrets.toml`; empty is automatic: ChatGPT, then OpenRouter, then local). The pick covers the conversation and the helper jobs. The tokens live in OS app-data (`chatgpt.json` beside `secrets.toml`), never in the vault and never in env. The code is under `src/runtime/byok/`:
  - `chatgpt-auth.js`: sign-in and hourly token renewal.
  - `chatgpt-responses.js`: requests to OpenAI's Responses API by the plan's rules. The conversation model is `DEFAULT_CHATGPT_MODEL`.
  - `chatgpt-decisions.js`: the turn decision. OpenAI refuses plan sign-ins on its Decisions API (seen live), and a full-size GPT answers too late to be used. So: Jev through a saved OpenRouter key when there is one, else the plan's small GPT when the account lists one, else no decision and the keyword rules decide.
  - `chatgpt-gateway.js`: Em's helper jobs (nod line, answer check, web search, research reports, deep image reads, layout and style reviews, meeting notes) are written against OpenRouter. With a sign-in and no OpenRouter key they get a stand-in key, and their requests are answered on the plan instead of going to OpenRouter. Small jobs use the plan's small GPT; the rest use the conversation model.
  - Making images is the exception: OpenAI does not offer it on plan-paid requests. Image requests go to OpenRouter when a key is also saved, and are refused with a plain reason when not.
- **Test keys.** BYOK tests may use a dedicated, low-limit key named `A6_TEST_<PROVIDER>_API_KEY`. Store it as a Secret in CI and dev only, never in a release build, and read it only from test files.
- `npm run check:llm-providers` runs in CI. It fails on provider hosts or SDKs outside BYOK paths and tests, on any env read of a provider key (BYOK paths included), and on a test key read outside tests. A real exception needs an `ALLOWLIST` entry with a reason.
- **Switches default on.** A feature flag that is on by default turns off with `=0`. Capture pages is the exception: it launches a browser, so it stays off until Settings → Em → Capture pages, or `A6_CAPTURE_PAGES=1`. `A6_CAPTURE_PAGES=0` forces it off.

## Where values live

| Kind | Where |
|---|---|
| User model keys | Settings in the app (OS app-data) |
| Local overrides | Your shell, or a git-ignored `.env.local` |
| CI secrets | GitHub Actions secrets (`A6_RELEASE_TOKEN` in `release.yml`) |
| Cloud Agent keys | Cursor dashboard, Cloud Agents > Secrets |

## Add a variable

1. Read it in code with a literal name: `env.A6_NEW_THING` or `process.env.A6_NEW_THING`.
2. Add `# A6_NEW_THING=   # what it does` to the right section of `.env.example`.
3. Run `npm run check:env`.

A computed read such as `process.env[key]` is invisible to the check. List those names by hand.

## Rotate a secret

1. Make a new key at the provider.
2. Put it where it lives (Settings, GitHub secret, or Cursor secret).
3. Confirm the app or workflow works.
4. Revoke the old key at the provider.

Hosted A6 (the `hawkhill` repo) follows the same standard. Its list is `hawkhill/.env.example`, with `npm run check:env`.
