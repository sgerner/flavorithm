# Flavorithm

Flavorithm is a kitchen companion for planning meals around the food you already have. Keep a pantry, browse or generate recipes, plan the week, and turn recipes into a shopping list. It runs as a self-hostable web app and can be used as a guest or with an account for household sync. Self-hosters can use local accounts, an OpenID Connect provider, or a trusted reverse-proxy authentication service.

## Screenshots

The paired images below show desktop and phone layouts; phone captures use a 390 × 844 viewport. Screenshots use the sample kitchen or an isolated test account; they contain no account credentials. Import review uses a deterministic model response for repeatable UI testing. Click an image to view it at full size.

| Screen           | Desktop                                                                                                                                                             | Mobile                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover         | <a href="docs/screenshots/desktop-discover.jpg"><img src="docs/screenshots/desktop-discover.jpg" width="640" alt="Discover recipes on desktop"></a>                 | <a href="docs/screenshots/mobile-discover.jpg"><img src="docs/screenshots/mobile-discover.jpg" width="260" alt="Discover recipes on mobile"></a>                 |
| Offline pantry   | <a href="docs/screenshots/desktop-offline-pantry.png"><img src="docs/screenshots/desktop-offline-pantry.png" width="640" alt="Offline pantry edits on desktop"></a> | <a href="docs/screenshots/mobile-offline-pantry.png"><img src="docs/screenshots/mobile-offline-pantry.png" width="260" alt="Offline pantry edits on mobile"></a> |
| Pantry           | <a href="docs/screenshots/desktop-pantry.jpg"><img src="docs/screenshots/desktop-pantry.jpg" width="640" alt="Pantry on desktop"></a>                               | <a href="docs/screenshots/mobile-pantry.jpg"><img src="docs/screenshots/mobile-pantry.jpg" width="260" alt="Pantry on mobile"></a>                               |
| Meal planner     | <a href="docs/screenshots/desktop-planner.jpg"><img src="docs/screenshots/desktop-planner.jpg" width="640" alt="Meal planner on desktop"></a>                       | <a href="docs/screenshots/mobile-planner.jpg"><img src="docs/screenshots/mobile-planner.jpg" width="260" alt="Meal planner on mobile"></a>                       |
| Shopping list    | <a href="docs/screenshots/desktop-shopping.jpg"><img src="docs/screenshots/desktop-shopping.jpg" width="640" alt="Shopping list on desktop"></a>                    | <a href="docs/screenshots/mobile-shopping.jpg"><img src="docs/screenshots/mobile-shopping.jpg" width="260" alt="Shopping list on mobile"></a>                    |
| Recipe details   | <a href="docs/screenshots/desktop-recipe.jpg"><img src="docs/screenshots/desktop-recipe.jpg" width="640" alt="Recipe details on desktop"></a>                       | <a href="docs/screenshots/mobile-recipe.jpg"><img src="docs/screenshots/mobile-recipe.jpg" width="260" alt="Recipe details on mobile"></a>                       |
| Nutrition        | <a href="docs/screenshots/desktop-nutrition.jpg"><img src="docs/screenshots/desktop-nutrition.jpg" width="640" alt="Nutrition details on desktop"></a>              | <a href="docs/screenshots/mobile-nutrition.jpg"><img src="docs/screenshots/mobile-nutrition.jpg" width="260" alt="Nutrition details on mobile"></a>              |
| Settings         | <a href="docs/screenshots/desktop-settings.jpg"><img src="docs/screenshots/desktop-settings.jpg" width="640" alt="Settings on desktop"></a>                         | <a href="docs/screenshots/mobile-settings.jpg"><img src="docs/screenshots/mobile-settings.jpg" width="260" alt="Settings on mobile"></a>                         |
| Taste onboarding | <a href="docs/screenshots/desktop-onboarding.jpg"><img src="docs/screenshots/desktop-onboarding.jpg" width="640" alt="Taste preference onboarding on desktop"></a>  | <a href="docs/screenshots/mobile-onboarding.jpg"><img src="docs/screenshots/mobile-onboarding.jpg" width="260" alt="Taste preference onboarding on mobile"></a>  |
| Recipe import    | <a href="docs/screenshots/desktop-import.jpg"><img src="docs/screenshots/desktop-import.jpg" width="640" alt="Recipe import on desktop"></a>                        | <a href="docs/screenshots/mobile-import.jpg"><img src="docs/screenshots/mobile-import.jpg" width="260" alt="Recipe import on mobile"></a>                        |
| Import review    | <a href="docs/screenshots/desktop-import-draft.jpg"><img src="docs/screenshots/desktop-import-draft.jpg" width="640" alt="Editable imported recipe on desktop"></a> | <a href="docs/screenshots/mobile-import-draft.jpg"><img src="docs/screenshots/mobile-import-draft.jpg" width="260" alt="Editable imported recipe on mobile"></a> |

## Features

| Area                           | What it does                                                                                                                                                                                                                     | Guest kitchen                                                                         | Signed-in kitchen                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover and recipe collection | Browse personalized suggestions; search, filter, save, rate, edit, and delete recipes.                                                                                                                                           | Stored in this browser.                                                               | Starter recipes sync with the household; each person's ratings stay private.                                                                          |
| Pantry                         | Add, edit, and remove ingredients with quantities, units, categories, and optional expiry dates. Bulk text entry and browser dictation are available; an image-capable model can suggest items from a photo.                     | Stored in this browser.                                                               | Shared with the household. Photo suggestions require an account and an AI connection.                                                                 |
| Recipe generation              | Generate recipe ideas using pantry contents, taste preferences, and recipe ratings.                                                                                                                                              | Unavailable.                                                                          | Requires a connected model and an account. Review ingredients, allergens, and instructions.                                                           |
| Recipe import                  | Paste a recipe link, recipe text, or rough ingredient notes; attach, paste, or drop a photo; or dictate text. Public `schema.org/Recipe` links import without AI; unstructured pages, text, and photos use your connected model. | Input can be prepared before sign-in.                                                 | Requires sign-in. Structured links import without AI; unstructured pages, text, and photos need a connected model (image support for photos) to save. |
| Meal planner                   | Schedule and edit meals across a seven-day week, choose servings, record cooked meals and leftovers, and optionally deduct pantry stock.                                                                                         | Stored in this browser.                                                               | Shared with the household.                                                                                                                            |
| Shopping list                  | Add or edit items manually, refresh scoped recipe/week requirements without duplicating quantities, retain purchases, subtract usable pantry amounts, move purchases into the pantry, or export text.                            | Stored in this browser.                                                               | Shared with the household.                                                                                                                            |
| Online recipe search           | Search for recipes with source links, then open them in the same import-and-review flow.                                                                                                                                         | Unavailable.                                                                          | Requires a server-side Brave Search key for search. Structured recipe pages import without AI; unstructured pages fall back to a connected model.     |
| Household                      | Share a kitchen with owner-controlled invitations, member removal, and invitation revocation.                                                                                                                                    | Unavailable.                                                                          | Members share pantry, recipes, meal plan, and shopping list. Invitations are one-use codes that expire after 48 hours; the app does not email them.   |
| Settings and taste preferences | Choose theme and color mode, set cooking time, complexity, cuisine, diet, and allergy preferences, and connect a model.                                                                                                          | Preferences stay in this browser.                                                     | Preferences belong to the account; recipe ratings and taste feedback are not shared with household members.                                           |
| Install and offline shell      | Install Flavorithm where the browser supports PWA installation.                                                                                                                                                                  | Previously loaded app shell and this device's saved kitchen may be available offline. | API sync and all server-backed features need a connection.                                                                                            |

A new guest kitchen starts with eight curated recipes, a sample pantry, and three planned meals. A newly registered account starts with the same recipe collection and an empty pantry, plan, and shopping list. Guest edits live in browser `localStorage`; accounts sync kitchen state through the server. Household changes synchronize through requests with version checks. This is not a live collaborative editor.

## Basil, your kitchen butler

The optional **Ask Basil** chat opens alongside the usual screens. Basil is a traditional English butler with firm culinary opinions, formal manners, a pointedly raised eyebrow, and a barely concealed conviction that he runs the household. He addresses the proprietor as “Master” followed by their display name, or “master of the house.” Ask him to build or critique a recipe, plan the week, use expiring ingredients, manage groceries, or change your cooking preferences.

His retro pixel portrait blinks, raises an eyebrow, ponders requests, and flaps its moustache as replies arrive. These are visual reactions, not spoken audio; reduced-motion preferences disable the animation.

Chat uses your existing AI connection and requires sign-in. Basil receives the current kitchen, your display name, and recent conversation; API keys and account credentials are not included in his kitchen context. Replies render as Markdown. Proposed changes appear as action cards with one-click add, update, or remove buttons; dependent changes stay together in one action. They update the same kitchen used by the regular screens. Animated waiting and sync indicators show requests in progress, and **Stop** cancels a pending reply. Settings, imports, voice capture, account, and household tasks open the existing controls. Sensitive account operations retain their normal confirmation flows. Conversation stays in memory for the current account and is cleared when the account changes or the page reloads.

## Run locally

Requirements: Node.js 24 or newer and npm. Flavorithm uses Node's built-in `node:sqlite` module.

```sh
git clone https://github.com/sgerner/flavorithm.git
cd flavorithm
npm ci
cp .env.example .env
npm run dev
```

Vite prints the local development URL. You can begin as a guest, or create an account to try server sync and household features. AI, online recipe search, password recovery email, and hosted ChatGPT plan access need the optional connections described below.

For a disposable signed-in demo kitchen, run the seed command and start the app against its database:

```sh
npm run seed:dev
FLAVORITHM_DB_PATH=data/flavorithm.dev.sqlite npm run dev
```

The command prints a randomly generated demo password once. It refuses to seed the default application database or overwrite a database that contains data. See [development fixtures](docs/dev-fixtures.md).

To build and run the production Node server locally:

```sh
npm run build
npm start
```

`npm start` serves the SvelteKit Node adapter through `server.mjs`. The default listener is `0.0.0.0:3000`; `HOST` and `PORT` configure it. By default, SQLite is stored at `data/flavorithm.sqlite` relative to the working directory. Set `FLAVORITHM_DB_PATH` to use a different file or `:memory:` for disposable development use.

## Application structure

The UI is a SvelteKit single-page app: Discover, My pantry, Meal planner, Shopping list, and Recipe collection are views within `/`. Settings, onboarding, recipe details, account, and household flows open as dialogs. Server endpoints live under `/api`.

```text
src/
  app.css                         global styles and responsive layout
  hooks.server.ts                 session lookup and response security headers
  service-worker.ts               static asset cache and offline navigation shell
  lib/
    components/RecipeDetail.svelte recipe details, cooking steps, nutrition, ratings
    components/RecipeImport.svelte capture input and editable recipe drafts
    data.ts                        starter recipes, pantry, and initial guest kitchen
    domain.ts                      unit-aware shopping calculations and taste summary
    types.ts                       shared kitchen types
    server/
      ai.ts                        provider adapters, validation, search, recipe import
      chatgpt-inference.ts          ChatGPT model catalog and Responses API
      chatgpt-oauth.ts               consent, callbacks, token refresh and revocation
      db.ts                         SQLite accounts, household state, auth, invitations
      oauth-storage.ts               encrypted ChatGPT credential storage
  routes/
    +page.svelte                    app views and interactions
    api/                            authentication, kitchen, AI, export, and OAuth APIs
static/                             icons, PWA manifest, and recipe placeholder
scripts/                            demo seed and production smoke check
tests/                              domain, API, provider, and OAuth tests
docs/                               setup notes and development fixture guide
server.mjs                          production Node HTTP entry point
```

### HTTP routes

| Path                                | Methods       | Purpose                                                                                                            |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `/`                                 | `GET`         | Single-page application and password-reset link handling.                                                          |
| `/api/auth`                         | `GET`, `POST` | Read the current session; local mode also handles password sign-in, registration, and recovery actions.            |
| `/auth/login`                       | `GET`         | Begin OIDC sign-in when `FLAVORITHM_AUTH_MODE=oidc`.                                                               |
| `/auth/callback`                    | `GET`         | OIDC authorization-code callback.                                                                                  |
| `/auth/logout`                      | `GET`         | End the current application session.                                                                               |
| `/auth/meta`                        | `GET`         | Read the server-selected authentication mode and its public capabilities.                                          |
| `/api/state`                        | `GET`, `PUT`  | Read or save a signed-in household kitchen. Writes use `ETag` preconditions to detect stale state.                 |
| `/api/household`                    | `GET`, `POST` | List household members; create an invite code, join, or leave.                                                     |
| `/api/export`                       | `GET`         | Download the signed-in account and kitchen data exposed by the export endpoint as JSON.                            |
| `/api/models`                       | `GET`         | Load a provider model catalog or the connected ChatGPT account's catalog.                                          |
| `/api/recipe-import`                | `POST`        | Import a public HTTPS recipe URL via `schema.org/Recipe` data or connected AI fallback. Requires sign-in.          |
| `/api/ai`                           | `POST`        | Generate recipes, recognize ingredients, estimate nutrition, search, or capture an import draft. Requires sign-in. |
| `/api/voice`                        | `GET`, `POST` | Probe local Whisper reachability (`GET`) or transcribe a bounded PCM WAV recording (`POST`). Requires sign-in.     |
| `/api/recipe-covers`                | `POST`        | Upload and store a household-scoped JPEG recipe cover photo. Requires sign-in.                                     |
| `/api/recipe-covers/[id]`           | `GET`         | Serve a stored JPEG recipe cover photo to members of the owning household. Requires sign-in.                       |
| `/api/connections/chatgpt`          | `GET`, `POST` | Check connection availability and status, start consent, or disconnect an account.                                 |
| `/api/connections/chatgpt/callback` | `GET`         | Hosted ChatGPT OAuth callback. Local development uses a temporary loopback callback instead.                       |

## AI connections and external services

AI actions require a signed-in Flavorithm account. In **Settings → AI connection**, search providers or model names in one Connection input. ChatGPT subscription appears first before typing; selecting an API provider reveals its key field and a searchable model picker. Supported model-specific reasoning settings appear after model selection. See the [AI connection guide](docs/ai-connections.md).

- **Provider API key (including OpenAI, Anthropic, OpenRouter, Gemini, and compatible models.dev providers):** enter the provider's API key in the current tab. It remains in tab memory and is sent to Flavorithm's server for the requested operation; it is not stored in SQLite or browser `localStorage`. Requests use that provider's API billing. The model list for these connections comes from models.dev.
- **ChatGPT subscription:** authorize Flavorithm directly with ChatGPT. The app obtains an account model catalog and sends eligible requests through the Codex subscription service or, for separately registered Sign in with ChatGPT clients, the public OpenAI Responses API. This is separate from an OpenAI API key and its billing. The app never silently falls back to API-key billing when plan access is unavailable. No ChatGPT conversations or memories are imported.

Recipe generation, nutrition estimates, photo ingredient recognition, and recipe-import drafts support the selected model connection. Vision requests need a model that accepts images. Nutrition values are estimates per serving, including the values in the curated starter recipes. Voice input supports browser dictation, local Whisper, Groq, and Deepgram. Configured transcription records audio in Firefox and other browsers using microphone permission; see [voice setup and provider options](docs/voice-input.md). On Skynet, run `deploy/skynet/setup-whisper.sh` once after deploying to install the private CPU-based Whisper service; the model and service stay off public ports.

ChatGPT subscription connections default to an experimental Codex device-code flow: open ChatGPT, enter the displayed code, then return to Flavorithm and choose a model. Users need no API key, local server, connector download, or terminal. Account credentials stay encrypted on the server. Codex connections use the Codex subscription service, while separately registered Sign in with ChatGPT connections use the public Responses API. Test suites mock provider endpoints; real account consent and a completed live recipe request remain the final access checks. See [ChatGPT connection setup](docs/chatgpt-oauth.md).

Online recipe search is a separate Brave Search integration, configured with `BRAVE_SEARCH_API_KEY`. Search results link to their sources. Recipe capture accepts public HTTPS recipe pages, first reading embedded recipe data and otherwise using readable page text. The server rejects private/local addresses, credentials in URLs, and nonstandard ports; it pins public DNS results, revalidates up to three redirects, and caps pages at 1 MB. Access restrictions, JavaScript-only pages, or missing recipe content can prevent an import; paste the text or add a screenshot instead.

### Optional host-wide ChatGPT connection

An operator can use one Codex device-code connection and model for every signed-in account on a host, including accounts in different households. This is opt-in. Only the explicitly designated host admin sees the sharing controls; household ownership alone does not grant access.

1. Find the trusted user's existing Flavorithm ID in the SQLite `users` table. For a running Docker installation:

   ```sh
   docker exec -i flavorithm node --input-type=module <<'JS'
   import { DatabaseSync } from 'node:sqlite';
   const db = new DatabaseSync(process.env.FLAVORITHM_DB_PATH, { readOnly: true });
   console.table(db.prepare('SELECT id, name FROM users').all());
   db.close();
   JS
   ```

2. Set `FLAVORITHM_HOST_ADMIN_USER_ID=<existing-user-id>` in the server's private `.env`. Use the Flavorithm user ID from step 1. To let other signed-in users use the host connection, also set `FLAVORITHM_HOST_AI_SHARED=true`; without it only the admin uses it. Set `FLAVORITHM_CHATGPT_AUTH_FLOW=device` if the deployment otherwise uses a registered hosted OAuth client.
3. Restart the server to load the environment. For Docker, recreate the app container so it receives the new values: `docker compose up -d --no-deps --force-recreate flavorithm`. On Skynet, include `-p flavorithm -f compose.yml -f deploy/skynet/compose.override.yml` with the Compose command, as shown in the [deployment guide](docs/docker-deployment.md).
4. Sign in as the designated user and open **Settings → AI connection**. Select **ChatGPT subscription**. Reuse an already connected Codex account or click **Continue with ChatGPT**, open the displayed ChatGPT device-login link, enter the one-time code, and finish approval there. Wait for Flavorithm to show **Connected**. A ChatGPT provider preference alone does not mean credentials have been saved; if no account is connected, complete this login first. Keep the initiating tab open; pending logins survive server restarts and retry brief outages when the database and encryption key are persisted. Start again if the code expires, the tab is reloaded, or Flavorithm reports an interrupted final token exchange.
5. Choose an available model, then click **Use selected connection for this host** under **Host AI administration**. Confirm that settings show **Host connection enabled** and the chosen model.

While enabled (and, for users other than the admin, only with `FLAVORITHM_HOST_AI_SHARED=true`), the server uses this connection and model by default for recipe generation, nutrition estimates, ingredient recognition, recipe-import drafts, and Ask Basil without overwriting saved personal preferences. Other users see **Host ChatGPT connection** and the read-only host model without the admin's identity or credentials, and any signed-in user can enable a personal AI override in Settings to use their own API key or ChatGPT subscription instead. Credentials stay encrypted on the server; accounts using the host default share the subscription's allowance and limits. Household data stays scoped to its household. Brave recipe search and voice transcription keep their separate configurations.

To stop sharing, the admin can click **Disable host connection**. Disconnecting the backing account or removing/changing `FLAVORITHM_HOST_ADMIN_USER_ID` and restarting also disables sharing. Personal connections are retained. To switch the host account or model, disable sharing, select the desired connected Codex account and model, and enable it again. See [ChatGPT connection setup](docs/chatgpt-oauth.md#optional-host-wide-codex-connection) for storage and authorization details.

### Import a recipe

Choose **Import** in Discover or Recipe collection. Enter an optional HTTPS **Recipe link** to fetch a webpage, use **Recipe text** for complete recipes or rough ingredient notes (a standalone HTTPS link in the text box also still fetches that page), and use **Changes for AI (optional)** (up to 2,000 characters) to adapt a linked or pasted recipe—such as swapping ingredients, scaling servings, or making dietary substitutions. Add a JPG, PNG, or WebP photo (up to 20 MB, resized automatically in the browser before upload), paste an image from the clipboard, or drop a photo, link, or text into the box. **Use voice** records and appends editable transcription to your notes using the selected voice connection (or browser dictation). Recipe text input is limited to 20,000 characters.

Choose **Create recipe draft**, then review quantities, servings, instructions, source provenance, and any estimate notes. Structured recipe text—including recipes exported with **Share** that carry `Notes`, per-serving `Nutrition`, and a `Source:` link—is parsed locally without AI or sign-in, preserving cook’s notes and eight per-serving macros while skipping ambiguous yields (such as `1 loaf`) or per-100g values for manual review. Fetching a **Recipe link** requires sign-in across all authentication modes (`local`, `oidc`, and `proxy`): standalone public HTTPS pages with `schema.org/Recipe` metadata are parsed directly on the server without AI credentials (labeling any unapplied notes in **Estimates to check**), while entering **Changes for AI (optional)** or importing unstructured pages, rough notes, or photos uses your connected model and skips unadapted source webpage macros when adapting a recipe. Raw links pasted alongside prose in the text box are never fetched; the draft warns in **Estimates to check** and notes that no webpage was fetched. Ingredients, steps, recipe details, and per-serving nutrition are editable. Dismiss notes you have resolved; remaining notes stay with the saved recipe. Nutrition remains an estimate and can be re-estimated from the saved recipe after ingredient or serving changes. **Save recipe** adds the draft to the household’s collection and makes it available for planning, shopping lists, and ratings.

Input and photos stay in page memory until cleared, saved, or the page reloads; they are not added to pantry or kitchen storage while drafting. Closing and reopening Import restores an unfinished draft. **Clear** removes source input and **Discard draft** starts over. In-page sign-in and model setup return to Import with the source intact. If a ChatGPT popup is blocked while an import exists, an explicit new-tab sign-in link keeps the draft in the original tab. Generation sends only the import source and selected connection details; it does not include pantry contents, preferences, or ratings. Photo contents are sent to the selected model provider; signed-in users can save an attached import photo as the recipe’s cover image during review (resized and stored for their household on save), upload a replacement cover, or remove it before saving.

The `/api/ai` action `capture` returns `{ recipe, assumptions }` without saving it. Text, URL, and image responses use the same validated recipe schema and fixed provider adapters, including ChatGPT plan Responses requests. Provider failures leave the source available for correction and retry. Closing an in-flight import aborts the client request and forwards cancellation to page/provider work; a provider may still bill work already performed. Unit tests mock providers; UI testing uses an isolated database and intercepted local AI responses, and does not establish live model quality or account entitlement.

## Configuration

Copy `.env.example` to `.env`. No provider key is needed for the basic local app. Leave optional values empty until you configure that feature.

| Variable                              | Default or format                                         | Use                                                                                                                                                                                                                                    |
| ------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLAVORITHM_DB_PATH`                  | `./data/flavorithm.sqlite`                                | SQLite database path. The parent directory is created automatically. Use a persistent writable path in production.                                                                                                                     |
| `HOST`                                | `0.0.0.0`                                                 | Production Node server listen host.                                                                                                                                                                                                    |
| `PORT`                                | `3000`                                                    | Production Node server listen port.                                                                                                                                                                                                    |
| `ORIGIN`                              | `http://localhost:<PORT>` in `npm start`                  | Public HTTP(S) origin, without a path. Set the public HTTPS origin behind a production proxy; used to pin the request origin and build recovery links.                                                                                 |
| `FLAVORITHM_AUTH_MODE`                | `local`                                                   | Authentication mode: `local`, `oidc`, or `proxy`. See the [SSO guide](docs/sso.md) before enabling OIDC or proxy authentication.                                                                                                       |
| `FLAVORITHM_OIDC_ISSUER`              | unset                                                     | OIDC issuer identifier from the provider's discovery configuration. Required in `oidc` mode.                                                                                                                                           |
| `FLAVORITHM_OIDC_CLIENT_ID`           | unset                                                     | OIDC client ID. Required in `oidc` mode.                                                                                                                                                                                               |
| `FLAVORITHM_OIDC_CLIENT_SECRET`       | unset                                                     | Optional secret for a confidential OIDC client.                                                                                                                                                                                        |
| `FLAVORITHM_OIDC_CLIENT_AUTH_METHOD`  | `post` with secret; `none` without                        | Client authentication at the token endpoint: `basic`, `post`, or `none`. Must match the provider registration.                                                                                                                         |
| `FLAVORITHM_OIDC_REDIRECT_URI`        | `${ORIGIN}/auth/callback`                                 | Optional explicit value; if set, it must exactly match the public callback URL registered at the provider.                                                                                                                             |
| `FLAVORITHM_OIDC_SESSION_TTL_SECONDS` | `3600`                                                    | OIDC app-session lifetime in seconds (300–86400).                                                                                                                                                                                      |
| `FLAVORITHM_PROXY_SHARED_SECRET`      | unset                                                     | Required in `proxy` mode. A long random value shared only with the trusted reverse proxy.                                                                                                                                              |
| `FLAVORITHM_PROXY_SECRET_HEADER`      | `x-flavorithm-proxy-secret`                               | Header carrying the shared secret from the trusted reverse proxy.                                                                                                                                                                      |
| `FLAVORITHM_PROXY_SUBJECT_HEADER`     | `x-authentik-uid`                                         | Header carrying the provider's stable user identifier in `proxy` mode.                                                                                                                                                                 |
| `FLAVORITHM_PROXY_EMAIL_HEADER`       | `x-authentik-email`                                       | Header carrying the user's email in `proxy` mode.                                                                                                                                                                                      |
| `FLAVORITHM_PROXY_NAME_HEADER`        | `x-authentik-name`                                        | Header carrying the user's display name in `proxy` mode.                                                                                                                                                                               |
| `FLAVORITHM_PROXY_ISSUER`             | `flavorithm:proxy`                                        | Stable namespace identifying the proxy identity source.                                                                                                                                                                                |
| `FLAVORITHM_PROXY_LOGOUT_URL`         | unset                                                     | Gateway logout redirect; setting it enables the proxy-mode sign-out action. Must use HTTPS, or loopback HTTP in development.                                                                                                           |
| `BRAVE_SEARCH_API_KEY`                | unset                                                     | Enables online recipe search. This is a server-side key.                                                                                                                                                                               |
| `RESEND_API_KEY`                      | unset                                                     | Enables password-reset and verification email delivery through Resend. Without it, operators can reset local passwords with `npm run auth:reset-password`.                                                                             |
| `EMAIL_FROM`                          | placeholder in `.env.example`                             | Verified Resend sender used for password recovery. Replace the example value before enabling delivery.                                                                                                                                 |
| `OPENAI_OAUTH_CLIENT_ID`              | unset                                                     | Issued/approved client ID for a hosted ChatGPT integration. Local dynamic registration does not use this value.                                                                                                                        |
| `OPENAI_OAUTH_REDIRECT_URI`           | unset                                                     | Exact hosted callback URI, ending in `/api/connections/chatgpt/callback`.                                                                                                                                                              |
| `OPENAI_OAUTH_CLIENT_SECRET`          | unset                                                     | Optional secret for an approved confidential OAuth client.                                                                                                                                                                             |
| `OPENAI_OAUTH_CLIENT_AUTH_METHOD`     | `none` for public; `client_secret_basic` for confidential | Must match the method registered for the hosted OAuth client.                                                                                                                                                                          |
| `FLAVORITHM_HOST_ADMIN_USER_ID`       | unset                                                     | Exact existing Flavorithm user ID allowed to manage the optional host-wide Codex connection. No default host admin.                                                                                                                    |
| `FLAVORITHM_HOST_AI_SHARED`           | `false`                                                   | Set to `true` to let every signed-in user use the admin's host Codex connection (shared paid allowance). Off by default: only the host admin uses it.                                                                                  |
| `FLAVORITHM_CHATGPT_AUTH_FLOW`        | automatic                                                 | Set `device` to force Codex device-code login, or `local` for same-computer SIWC development. See the [ChatGPT connection guide](docs/chatgpt-oauth.md).                                                                               |
| `FLAVORITHM_OAUTH_ENCRYPTION_KEY`     | base64 encoding of exactly 32 random bytes                | Stable key required for registered hosted OAuth and used by Codex/local OAuth when `oauth.key` is absent. Existing `oauth.key` files beside SQLite are read first; back up `oauth.key` whenever present plus this key when configured. |
| `WHISPER_TRANSCRIPTION_URL`           | unset                                                     | Exact HTTP(S) upload endpoint for optional local Whisper transcription (for example `http://whisper:8080/inference` or `.../v1/audio/transcriptions`). See [voice setup](docs/voice-input.md).                                         |
| `WHISPER_API_KEY`                     | unset                                                     | Optional Bearer token sent by the server to an authenticated local or OpenAI-compatible Whisper service.                                                                                                                               |
| `WHISPER_MODEL`                       | `whisper-1`                                               | Model name sent with multipart local Whisper uploads (`base` on Skynet; `whisper.cpp` uses the model loaded by its server).                                                                                                            |
| `ADDRESS_HEADER`, `XFF_DEPTH`         | unset                                                     | Optional SvelteKit client-address settings. Configure only behind a trusted proxy that strips incoming forwarded-address headers.                                                                                                      |

Provider API keys are entered in Settings and are not configured through environment variables. For hosted OAuth requirements and token handling details, see the [ChatGPT connection guide](docs/chatgpt-oauth.md).

Authentication mode is selected by the server operator. See [SSO and trusted proxy setup](docs/sso.md) for provider setup, identity mapping, and logout behavior.

In `local` authentication mode, signed-in users can update their display name, change their email address (after confirming their current password), and rotate their password from **Settings**. Changing an email address or password rotates the active browser session and revokes sessions on other devices plus pending reset links. When Resend is not configured, operators can recover a locked-out local account from a host or container terminal (prefer `--password-stdin` so replacement passwords stay out of shell arguments, history, and terminal scrollback):

```sh
# Prompt silently and pipe a chosen password (10–128 characters) via standard input:
read -rs NEW_PASSWORD && printf '%s\n' "$NEW_PASSWORD" | npm run auth:reset-password -- --email cook@example.com --password-stdin; unset NEW_PASSWORD

# In Docker Compose (reading from standard input):
read -rs NEW_PASSWORD && printf '%s\n' "$NEW_PASSWORD" | docker exec -i flavorithm npm run auth:reset-password -- --email cook@example.com --password-stdin; unset NEW_PASSWORD

# Or omit --password-stdin to generate and print a one-time replacement password:
npm run auth:reset-password -- --email cook@example.com
```

Pass `--db /path/to/flavorithm.sqlite` when targeting a non-default database file (such as `data/flavorithm.dev.sqlite` from `npm run seed:dev`).

## Storage, synchronization, and backups

SQLite stores account and household records, password hashes for local accounts, hashed sessions and reset tokens, SSO identity mappings, household invites, shared kitchen state, per-account preferences, and encrypted ChatGPT connection data. The schema is initialized when the server starts. SQLite uses write-ahead logging for a file-backed database.

Guest kitchen data is saved in this browser's `localStorage`. For signed-in users, the browser keeps a local copy for the interface and syncs kitchen state to the server. Household state is shared; preferences and recipe ratings are per account. Pending edits are durably stored per account and household. On reconnect the app merges independent field changes against the latest server state using ETags; competing edits remain on the device for explicit review. Unreadable or invalid offline journal entries are moved to bounded per-account quarantine keys (`flavorithm-quarantined-journal:v1:<userId>:<householdId>:<slot>`) instead of blocking valid edits, and **Back up my changes** exports pending and quarantined payloads (`flavorithm-kitchen.json`) before resolving conflicts or clearing browser data. Account/household identity checks prevent a departing member’s queued state from uploading to a different kitchen.

Back up the database with a SQLite-consistent backup while the server is running, for example:

```sh
mkdir -p backups
sqlite3 data/flavorithm.sqlite ".backup 'backups/flavorithm-backup.sqlite'"
```

Alternatively, stop the app gracefully and copy the database after the process exits. Do not copy only the main `.sqlite` file while the app is running: uncheckpointed changes may still be in its write-ahead log. Also back up `oauth.key` whenever present (Codex device-code login, host-wide ChatGPT sharing, and local OAuth use `oauth.key` when that file exists) as well as `FLAVORITHM_OAUTH_ENCRYPTION_KEY` when configured, separately from SQLite. Without the matching key, encrypted OAuth credentials in a restored database cannot be decrypted. Store backups and keys securely, and test a restore before relying on them.

To restore a file-copy backup, stop the app first, replace the database, and remove any old `-wal` or `-shm` sidecars before restarting. Restore any `oauth.key` from the backup—or delete any existing `oauth.key` in the target directory when the backup omits `oauth.key`—and restore any configured `FLAVORITHM_OAUTH_ENCRYPTION_KEY` at the same time. For Docker named volumes and the Skynet bind mount, use the [Docker backup and restore steps](docs/docker-deployment.md#back-up-and-restore) so the copied files keep the runtime user's ownership.

The app includes a personal JSON export in Settings. It is not a replacement for a database backup: it does not contain server credentials or encrypted OAuth tokens.

## PWA and offline behavior

The web manifest and service worker make the app installable in browsers that support installation. The worker caches same-origin build assets and a credential-free app shell, and uses network-first navigation with the shell as an offline fallback. It does not cache `/api` responses or credentialed requests.

Previously loaded kitchen data and pending account edits remain in browser storage on that device. Offline edits survive reloads and retry after reconnection, with conflicts presented for review. Offline access is limited to data already on that device and the cached shell. Sign-in, household synchronization, AI requests, online model discovery, password recovery, and web recipe search need a network connection. Recipe photographs may be hosted by Unsplash and may not load offline.

## Security and privacy notes

The app hashes passwords with scrypt and stores session-token hashes. Session cookies are `HttpOnly` and `SameSite=Lax`, and become `Secure` over HTTPS. Mutating endpoints check request origin; payloads are validated; authentication, AI, and household operations have rate limits; provider requests use fixed upstream endpoints; and model output is schema-validated. The app also sets browser security headers and avoids caching API responses.

ChatGPT access and refresh tokens are encrypted on the server with AES-256-GCM. Codex device-code, local, and previously imported connections use an owner-only `oauth.key` file beside the database when present, falling back to `FLAVORITHM_OAUTH_ENCRYPTION_KEY` before generating `oauth.key`; registered hosted OAuth credentials require a stable `FLAVORITHM_OAUTH_ENCRYPTION_KEY`. API-key values stay in tab memory but are sent to the selected provider through the Flavorithm server for each requested operation. Pantry data, preferences, photos, and prompts included in an AI request are sent to that selected provider. Review the provider's current data policy before connecting it.

These controls are not a security audit. Email verification is available from Settings with one-use expiring links; it does not block existing accounts from signing in. Emailed password recovery requires Resend with a verified sender; without it, local passwords can still be rotated in Settings while signed in or reset by an operator with `npm run auth:reset-password`. Household invites are codes to share privately, not emailed invitations. The operator of a public deployment is responsible for access control, backups, privacy disclosures, and data-retention policy.

## Deploy

The repo includes a multi-stage Docker image and Compose deployment. Follow the [Docker deployment guide](docs/docker-deployment.md) for Authentik forward-auth, Cloudflare DDNS, persistent SQLite storage, and automatic updates from GitHub. Run `npm run readiness` to check configuration without printing secrets. Follow [launch acceptance](docs/launch-checklist.md) for real email, provider, device, backup, and household checks. A configured key does not establish provider eligibility or successful delivery.

Build and run the Node adapter on Node.js 24 or newer. Put it behind a reverse proxy that terminates HTTPS and set `ORIGIN` to the public HTTPS origin. `server.mjs` pins the application host and protocol to that origin. Configure `ADDRESS_HEADER` and `XFF_DEPTH` only when the request path passes through a trusted proxy that removes client-supplied forwarding headers.

Give the process a persistent writable volume for `FLAVORITHM_DB_PATH`; the default path is under `data/`. This app is designed for a single app instance with a local SQLite database. Rate limits are held in process memory and are not shared between instances. Horizontal scaling needs shared storage, a shared OAuth encryption key, and a distributed rate limiter; that deployment setup is not provided here.

## Commands and checks

| Command                       | Description                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`                 | Start the Vite development server.                                                                                                                                                         |
| `npm run check`               | Sync SvelteKit types and run `svelte-check`.                                                                                                                                               |
| `npm test`                    | Run `tests/**/*.test.ts` recursively with a 30-second timeout (`npm test -- tests/<file>.test.ts`, `npm test -- tests/<dir>`, or `npm test -- --test-name-pattern="<pattern>"` to filter). |
| `npm run test:sso`            | Run the SSO and trusted-proxy integration tests. Build first.                                                                                                                              |
| `npm run build`               | Build the SvelteKit Node adapter app.                                                                                                                                                      |
| `npm start`                   | Run the built app with `server.mjs`.                                                                                                                                                       |
| `npm run test:smoke`          | Start the built app with an isolated in-memory database and exercise production HTTP routes. Build first.                                                                                  |
| `npm run test:browser`        | Run headless Chrome CDP checks (`scripts/browser-test.mjs`) for pantry, shopping, and keyboard focus flows. Build first.                                                                   |
| `npm run test:voice-browser`  | Opt-in local Chromium check for voice capture recovery, Settings/sign-in handoffs, and shopping/pantry dictation. Build first.                                                             |
| `npm run seed:dev`            | Create a disposable prefilled local demo account; see [development fixtures](docs/dev-fixtures.md).                                                                                        |
| `npm run auth:reset-password` | Reset a local account password from the terminal and revoke active sessions.                                                                                                               |
| `npm run readiness`           | Check deployment configuration without printing credentials.                                                                                                                               |
| `npm run format:check`        | Check Prettier formatting without changing files.                                                                                                                                          |
| `npm run format`              | Format the repository with Prettier.                                                                                                                                                       |

The automated `npm test` suite covers application logic and uses mocked provider/network responses without launching a browser or making live AI, Brave Search, Resend, or ChatGPT requests. Run `npm run test:voice-browser` locally after `npm run build` (with a local Chrome/Chromium binary) to verify end-to-end voice capture recovery and dictation UI flows; live camera selection, speech recognition services, installation prompts, and real reverse-proxy behavior still depend on the user's browser and hosting environment.

## Troubleshooting

| Symptom                                                  | Check                                                                                                                                                                                                                       |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node:sqlite` is unavailable                             | Use Node.js 24 or newer and confirm `node --version`.                                                                                                                                                                       |
| Sign-in works, but sync returns an error                 | Check that `FLAVORITHM_DB_PATH` is writable and persistent. If the kitchen changed elsewhere, reload the latest shared state before editing again.                                                                          |
| ChatGPT connection is unavailable locally                | Start the app on the same computer where you open it, use `localhost` or `127.0.0.1`, and complete consent in that browser. A phone connecting to another computer cannot complete the local loopback callback.             |
| Hosted ChatGPT OAuth is unavailable                      | For device-code login, enable the grant in ChatGPT security settings or ask your workspace admin. For registered SIWC, check the issued client, callback, and encryption key. See the [OAuth guide](docs/chatgpt-oauth.md). |
| Model catalog or AI operation fails                      | Check the selected connection, model support, account consent or API key, provider availability, network access, and provider quota. Image recognition requires a vision-capable model.                                     |
| Online recipe search returns no results                  | Configure `BRAVE_SEARCH_API_KEY`; search also requires a signed-in account and internet access.                                                                                                                             |
| Password recovery reports it is not configured           | Set `RESEND_API_KEY`, `EMAIL_FROM` to a verified sender, and a valid public `ORIGIN`, or pipe a new password to `npm run auth:reset-password -- --email <user@example.com> --password-stdin` on the server.                 |
| Pantry dictation does not start                          | Grant microphone access on HTTPS or localhost. In Settings → Voice input, choose local Whisper or a cloud transcription provider for browsers without SpeechRecognition.                                                    |
| Purchased list does not subtract an item from the pantry | Automatic subtraction requires a recognized compatible ingredient name and unit. Review and edit the generated list as needed.                                                                                              |

## Limitations

- AI-generated recipes, recognized pantry items, and nutrition values can be wrong. Nutrition values are estimates, not lab measurements or medical advice. Verify ingredients, allergens, quantities, cooking temperatures, and food safety yourself.
- Image recognition depends on the chosen vision-capable model and should be reviewed before adding items. Voice entry depends on browser support and permissions.
- Recipe search depends on Brave. Public HTTPS link imports use structured recipe data when available, with bounded page-text fallback. Inaccessible pages can be imported by pasting text or attaching a photo.
- Provider models, account eligibility, quotas, billing, and limits are managed by external services and can change. API-key billing and ChatGPT plan usage are separate.
- The Codex device-code connection is experimental and subject to provider model access and protocol changes. The separate registered SIWC integration requires its own approved client. Neither path requires users to run a local connector.
- The app is designed for one server instance. It reconciles pending edits when syncing but does not stream live multi-user updates. Household invitations are private codes rather than emailed invitations; multi-host deployment requires additional infrastructure.

### Recipe cover photos

Open a saved recipe and choose **Edit → Upload cover photo** to add or replace its cover. JPG, PNG, and WebP files up to 10 MB are accepted. Photos are resized to fit within 1200 pixels, converted to JPEG, and stripped of camera metadata. Choose **Remove cover** to use an illustration, then **Save changes** to keep the change. Import-source photos remain separate from cover photos.

Cover uploads require sign-in and a network connection. Photos are stored in the SQLite database, served only to members of the household, and included in database backups. JSON recipe exports contain cover references rather than image bytes; those references require access to the original installation and household. Uploaded photos are not available offline. Storage is limited to 50 MB per household; unused uploads older than 24 hours are reclaimed on subsequent uploads. Recent unfinished edits keep their photos during that window.

Recipes without photos use six local food illustrations, selected by title/tags with a stable varied fallback. These illustrations also display when a recipe image fails to load and are available with the cached app shell.
