<div align="center">

# AI Builder

**Prompt-to-app Studio for building websites and apps with the models configured in your provider pool.**

Describe a product, generate its files, edit the code, preview it, push it to GitHub, or download a ZIP. AI Builder sends Studio generation requests through its own provider boundary to the OpenAI-compatible endpoint configured by the owner.

[Repository](https://github.com/hojabed087-cmyk/Ai-app-buildar) · [AI Builder source](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main/client/src/pages) · [Studio backend](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main/server/src/services/studio) · [Issues](https://github.com/hojabed087-cmyk/Ai-app-buildar/issues) · [Actions](https://github.com/hojabed087-cmyk/Ai-app-buildar/actions) · [License](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/LICENSE)

</div>

## Product links

These links point to this repository only. The web app becomes available after you start the server locally or deploy it to your own host.

| Area | Local URL | Source or status |
| --- | --- | --- |
| AI Builder dashboard | [http://localhost:3001](http://localhost:3001) | [Client source](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main/client/src) |
| AI Builder Studio | [http://localhost:3001/studio](http://localhost:3001/studio) | [Studio page](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/client/src/pages/StudioPage.tsx) |
| Provider keys | [http://localhost:3001/keys](http://localhost:3001/keys) | [Keys components](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main/client/src/components/keys) |
| Model catalog | [http://localhost:3001/models](http://localhost:3001/models) | [Model pages](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main/client/src/pages) |
| GitHub releases | [Releases](https://github.com/hojabed087-cmyk/Ai-app-buildar/releases) | No release assets have been published yet |
| GitHub tags | [Tags](https://github.com/hojabed087-cmyk/Ai-app-buildar/tags) | No version tags have been published yet |
| Docker setup | [docker-compose.yml](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/docker-compose.yml) | Self-hosted deployment |

The repository currently has no published release assets or public hosted app URL. Run the [Build AI Builder applications workflow](https://github.com/hojabed087-cmyk/Ai-app-buildar/actions/workflows/desktop-release.yml) manually to create the six artifacts below. A tagged run or a manual run with `publish_release` enabled attaches them to a draft GitHub Release.

| Platform | Artifact | Build target |
| --- | --- | --- |
| Android | `ai-builder-android` | Debug APK WebView wrapper |
| Windows | `ai-builder-windows-x64` | x64 installer and ZIP |
| Windows | `ai-builder-windows-arm64` | ARM64 installer and ZIP |
| Linux | `ai-builder-linux-x64` | x64 AppImage and Debian package |
| Linux | `ai-builder-linux-arm64` | ARM64 AppImage and Debian package |
| macOS | `ai-builder-macos-universal` | Universal DMG and ZIP |

The Android project is a WebView wrapper. When starting the workflow manually, set `android_url` to the HTTPS URL where this AI Builder server is deployed. The default `https://example.com` value is only a build placeholder.

## What AI Builder does

AI Builder is the user-facing product layer. Studio generation is independent of the inherited router and is not required to expose any router workflow.

- Generate a website or app from a plain-language prompt.
- Create a project plan and write each source file separately.
- Preview generated HTML, CSS, and JavaScript in the browser.
- Refine an existing project with a second prompt.
- Open and edit generated files in the Code tab.
- Download every project file as a ZIP archive.
- Create a GitHub repository or push an update to an existing repository.
- Keep project files, build plans, and messages in the local database.
- Use a configured provider key through AI Builder Studio settings or environment variables.
- Select the model that AI Builder uses for code generation.

## How the model system works

AI Builder Studio uses one direct, OpenAI-compatible provider configuration. The endpoint, model ID, and API key are stored in AI Builder settings or supplied through environment variables; the API key is encrypted when saved in the local database.

1. Open **AI Builder settings** and configure the provider endpoint, model, and API key.
2. Open **AI Builder** and describe the website or app you want.
3. Generate or refine the project.

### Default Studio model

AI Builder Studio now connects directly to the provider endpoint saved in Studio settings. It does not fall back to the inherited router or a shared gateway key. The default endpoint is OpenAI-compatible at `https://api.openai.com/v1`; set a different provider in AI Builder settings or with the `AI_BUILDER_LLM_*` variables.

The Studio model configuration is implemented in [`server/src/services/studio/settings.ts`](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/server/src/services/studio/settings.ts). The generator is in [`server/src/services/studio/generator.ts`](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/server/src/services/studio/generator.ts).

## Install and run locally

### Requirements

- Node.js `20.18` or newer, below major version `25`
- npm `10` or newer
- A provider key added from the dashboard, or an existing compatible router configuration

### Start the development server

```bash
git clone https://github.com/hojabed087-cmyk/Ai-app-buildar.git
cd Ai-app-buildar
npm ci
npm run dev
```

Open [http://localhost:3001](http://localhost:3001). Create the dashboard account on the first visit, open **Keys**, add a provider key, and then open **AI Builder**.

### Build for production

```bash
npm ci
npm run build
npm run start -w server
```

The server serves the built client from `client/dist`.

### Docker

```bash
git clone https://github.com/hojabed087-cmyk/Ai-app-buildar.git
cd Ai-app-buildar
cp .env.example .env
docker compose up -d --build
```

The repository Docker configuration is [`docker-compose.yml`](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/docker-compose.yml). Keep the database volume and set a persistent `ENCRYPTION_KEY` before using the service with real provider credentials.

## Studio workflow

### 1. Create a project

Open **AI Builder**, describe the app or website, and submit the prompt. The planner chooses a stack and file list. The generator then writes each file and saves it as it completes.

Static projects normally contain `index.html`, `styles.css`, `app.js`, and `README.md`. A project that needs React can use the React/Vite stack.

### 2. Preview and refine

The Preview tab runs the generated project in a sandboxed iframe. The Code tab shows the project files. Use the composer at the bottom to request a change. A refinement rewrites only the files required for that change.

### 3. Download a ZIP

Open the Export tab and choose **Download .zip**. The archive contains the complete current project. Static projects can usually be opened directly through `index.html`.

### 4. Push to GitHub

Connect a GitHub personal access token from AI Builder settings. Then enter a repository name in the Export tab.

- A missing repository is created before the first push.
- An existing repository receives one commit containing the current project files.
- Empty repositories are initialized automatically.
- The GitHub token is encrypted before it is stored.

The push implementation is [`server/src/services/studio/github.ts`](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/server/src/services/studio/github.ts).

## Environment variables

These variables configure AI Builder's direct OpenAI-compatible provider. A saved Studio setting takes precedence over the environment value.

| Variable | Purpose | Default |
| --- | --- | --- |
| `AI_BUILDER_LLM_MODEL` | Model ID used by AI Builder | `gpt-4.1-mini` |
| `AI_BUILDER_LLM_BASE_URL` | Direct OpenAI-compatible chat-completions base URL | `https://api.openai.com/v1` |
| `AI_BUILDER_LLM_API_KEY` | Direct provider API key | Required unless saved in Studio settings |
| `ENCRYPTION_KEY` | Persistent key encryption key | Required for production |
| `PORT` | HTTP port | `3001` |
| `HOST_BIND` | Network bind address | Localhost-oriented default |

Provider credentials are encrypted by the server and are never placed in the Studio frontend.

## Main API routes

The dashboard routes require an authenticated session.

| Route | Purpose |
| --- | --- |
| `GET/POST /api/studio/projects` | List or create projects |
| `GET/DELETE /api/studio/projects/:id` | Read or delete a project |
| `POST /api/studio/projects/:id/generate` | Generate or refine files through an SSE stream |
| `GET /api/studio/projects/:id/zip` | Download the project ZIP |
| `POST /api/studio/projects/:id/push` | Push project files to GitHub |
| `GET/PUT /api/studio/settings` | Read or save Studio model settings |
| `PUT/DELETE /api/studio/settings/github` | Connect or remove GitHub credentials |
| `GET /api/studio/preview/:projectId/:previewKey/*` | Serve a keyed project preview |

The inherited compatibility routes remain isolated from the AI Builder Studio flow while the remaining backend migration is completed.

## Current repository version

| Component | Version or identity |
| --- | --- |
| Server package | `0.2.1` |
| Client package | `0.0.0` source build |
| Default Studio model | `gpt-4.1-mini` |
| Latest AI Builder commit | [`9c4f757`](https://github.com/hojabed087-cmyk/Ai-app-buildar/commit/9c4f757) |
| Default branch | [`main`](https://github.com/hojabed087-cmyk/Ai-app-buildar/tree/main) |

No release version is claimed for a downloadable app until a GitHub Release and its assets are published in this repository.

## Project structure

```text
client/                         React dashboard and AI Builder interface
server/src/routes/studio.ts    Studio API routes
server/src/services/studio/    Generator, ZIP, settings, and GitHub services
server/src/db/migrations/      Studio database migrations
docker-compose.yml              Container deployment
.env.example                    Environment variable reference
```

## Development checks

```bash
npm run build
npm run lint -w server
npm run lint -w client
npm run check:i18n -w client
npm run test:migrations -w server
```

## License

This repository is distributed under the [MIT License](https://github.com/hojabed087-cmyk/Ai-app-buildar/blob/main/LICENSE).
