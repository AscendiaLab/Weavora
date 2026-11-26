# Weavora

An open-source, local-first workspace for researching, creating, managing, and publishing content across platforms.

Weavora keeps source material, drafts, experiments, media, previews, and channel-specific publishing files together. AI is optional; the workspace remains useful for collecting sources, editing, reviewing, and exporting content without an AI provider.

## Features

- Collect and rank items from RSS feeds and optional Agent Reach sources.
- Keep article drafts, source links, experiments, and revisions together.
- Use an OpenAI-compatible API for optional research summaries and writing assistance.
- Generate article-specific image plans and optionally create images through the configured provider.
- Preview Markdown articles locally and export channel-specific packages.
- Upload drafts to a configured WeChat Official Account; final review and publication remain in WeChat.
- Keep local workflow state, activity logs, and backups in the project directory.

## Quick Start

Requirements: Node.js 22 or newer.

```powershell
git clone https://github.com/AscendiaLab/Weavora.git
cd Weavora
npm install
Copy-Item .env.example .env
npm run init
npm run ui
```

Open `http://127.0.0.1:4173`. Run the test suite with `npm test`.

## Configuration

Edit `config/profile.json` to set the workspace name, author, audience, and writing preferences. Add or remove public feeds in `config/sources.json`.

AI features are disabled until `OPENAI_API_KEY` and, when needed, `OPENAI_BASE_URL` and `OPENAI_MODEL` are set in `.env`. The application accepts OpenAI-compatible providers.

Optional integrations are configured through `.env`:

- `WECHAT_*` for uploading drafts to a WeChat Official Account.
- `DEVTO_SESSION_COOKIE` and `DEVTO_CSRF_TOKEN` for the optional dev.to image-generation integration. These are session credentials; keep them private and expect the integration to stop working if dev.to changes its interface.

## Local Data and Privacy

`.env`, `content/`, `logs/`, `config/profile.json`, `config/style-profile.json`, generated images, and user brand assets are local data and are excluded from Git. Do not commit API keys, cookies, account credentials, private drafts, or unpublished media.

Optional user-owned brand assets can be placed under `assets/brand/`. The application starts without them and does not include a default personal avatar or sticker collection.

## License

Licensed under the MIT License. See [LICENSE](LICENSE).
