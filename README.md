![Cognexa — Connecting Knowledge, Empowering Minds](web/public/og.png)

# Cognexa

**An AI-powered Learning Management System I built end to end** — course authoring,
learning, assessments, certificates, organizations, and an AI tutor, on one secure
full-stack platform.

[![CI](https://github.com/Sujit-S3/cognexa/actions/workflows/ci.yml/badge.svg)](https://github.com/Sujit-S3/cognexa/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-React%2019%20%2B%20Express-blue)
![Tests](https://img.shields.io/badge/tests-273%20passing-brightgreen)

I'm **SURYA SUJIT S**, a Computer Science & Systems Engineering student and
full-stack & AI developer. Cognexa is my flagship education platform: instructors
build real courses, learners actually learn and get certified, and organizations
manage their people — all on persisted data, no demo screens.

## Why I built it

Legacy LMS platforms feel clunky to build courses in and bolt AI on as an
afterthought. Cognexa fixes both: a drag-and-drop curriculum builder with
debounced autosave and optimistic concurrency, plus an AI tutor served through
an authenticated backend gateway so provider credentials never reach the browser.

## What it does

- **Instructor workspace** — persisted course drafts, setup/SEO, signed
  Cloudinary media uploads, review/publish/archive lifecycle, dashboard summaries.
- **Curriculum builder** — nested drag-and-drop ordering, seven lesson types
  (video, PDF, Markdown, rich text, external URL, YouTube, live-session),
  quizzes with question pools and randomization, assignments with rubric criteria.
- **Learner experience** — public catalog, enrollment, course player for every
  lesson type, server-computed progress with resume, timed quiz attempts with
  instant auto-grading, assignment submissions with attachments.
- **Certificates** — automatic, idempotent issuance when a learner completes all
  required lessons and passes every published assessment; on-demand PDF and
  public verification by code.
- **AI tutor** — authenticated, rate-limited, bounded server gateway with
  HTML-safe rendering; in production it refuses to silently fall back to a mock.
- **Organizations** — owner/admin/member roles, hashed time-limited email
  invitations, assigning members to published courses, per-member progress
  reporting, organization audit log.
- **Admin console** — searchable user directory, activate/deactivate, role
  changes with self-lockout guards, platform course oversight, audit log.
- **Notifications** — in-app center for grading and certificate events, plus
  password-recovery and invitation email when SMTP is configured.
- **Security-first auth** — short-lived access tokens, rotating hashed refresh
  sessions in `HttpOnly` cookies, session listing/revocation, RBAC for
  students, instructors, and admins.

The full supported surface (and what is deliberately not supported yet) is in
[docs/CAPABILITIES.md](docs/CAPABILITIES.md).

## Architecture

A modular-monolith Express API and a route-split React frontend communicating
over a versioned REST API, managed as a Turborepo monorepo. The active,
deployable surface is `web/` plus `Server/src/`; the frozen `Client/`
directory is a legacy migration reference only — do not run or deploy it.

```mermaid
graph TD
    Client[Client Browser (Vite/React)] -->|REST| API[Node.js / Express API]
    API --> DB[(PostgreSQL — Neon)]
    API --> Redis[(Redis rate limiting)]
    API --> AIProvider[AI Model Provider]
    API --> CDN[Cloudinary CDN]
```

| Layer    | Stack                                                                 |
| -------- | --------------------------------------------------------------------- |
| Frontend | React 19, Vite, TypeScript, React Router, TanStack Query, Zustand     |
| Backend  | Node.js, Express, TypeScript, Zod, Pino                               |
| Database | PostgreSQL (Drizzle ORM), checksum-protected SQL migrations           |
| Tooling  | Turborepo, pnpm workspaces, Docker, Kubernetes overlays               |
| Security | Helmet, `HttpOnly` cookies, bcrypt, gitleaks + CodeQL in CI           |

## Quality, verified

- **273 automated tests passing** — 227 API unit/integration tests (against a
  disposable PostgreSQL, migrated from empty through the committed SQL) and
  46 web tests, plus a Playwright E2E suite covering
  learner, instructor, admin, and organization journeys in CI.
- Lint, typecheck, production build, Prettier, and infrastructure validation
  all pass through one gate: `pnpm quality`.
- CI runs quality, E2E, dependency, secret-scan, CodeQL, container, and
  Kubernetes-manifest gates on every push.

## Run it locally

```bash
git clone https://github.com/Sujit-S3/cognexa.git
cd cognexa

corepack enable
pnpm install --frozen-lockfile

# Configure environment (never commit real .env files)
cp Server/.env.example Server/.env
cp web/.env.example web/.env
```

Set `SECRET_KEY` in `Server/.env` to a random string of at least 32 characters
and point `DATABASE_URL` at a local PostgreSQL (the Compose file below provides
one). Run `pnpm db:migrate` once to create the schema. Then:

```bash
pnpm dev        # web on http://localhost:5173, API on http://localhost:4000
pnpm quality    # format, infra validation, lint, typecheck, tests, build
```

Or with Docker Compose (PostgreSQL + Redis included; the API migrates on startup):

```bash
SECRET_KEY="your-32-character-secret" docker compose up --build
```

## Deployment status

Cognexa runs as a small hosted pilot on Render Free:
[cognexa-avr0.onrender.com](https://cognexa-avr0.onrender.com). Free-tier
hosting sleeps when idle, so the first load after a quiet period can take a
while (cold start) — it is a pilot for evaluation, not a production SLA.
The repository ships multi-stage Docker images,
Kubernetes base + staging/production overlays, and a single-service hosted
pilot image (`docker/hosted.Dockerfile`) that serves the built React app and
the versioned API from one origin, preserving the host-only `HttpOnly`
SameSite=Lax refresh cookie.

To run your own free hosted pilot (e.g. Render Free): create a free
[Neon](https://neon.tech) project for PostgreSQL, use an isolated TLS Redis, a
verified SMTP sender (STARTTLS on port 2525; common SMTP ports are blocked
there), and dedicated Cloudinary credentials. In Neon, copy the **pooled**
connection string (host contains `-pooler`) as `DATABASE_URL` and the
**direct** connection string as `DATABASE_DIRECT_URL` (migrations only), keeping
`sslmode=require` on both — staging/production refuse to boot without TLS. The
hosted image runs migrations on startup against the direct URL, then serves
traffic through the pooler. Set `CLIENT_URL` and `CORS_ALLOWED_ORIGINS`
to the exact assigned HTTPS origin, leave `COOKIE_DOMAIN` unset, generate
separate strong `SECRET_KEY` and `METRICS_AUTH_TOKEN` values, set `REDIS_URL`,
and enter the database, SMTP, and Cloudinary values from
`Server/.env.example` only in the provider's private environment dashboard —
never in git or chat.
Keep `REDIS_REQUIRED=true` and `COOKIE_SECURE=true`. Enable `ai_tutor` only
with a genuine AI gateway URL and key; otherwise leave `FEATURE_FLAGS` empty.
Deploy a single instance, probe `/health/ready`, then exercise login, reload,
logout, real email, and uploads before relying on it. Full detail:
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and
[docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md).

## Documentation

- [Capability matrix](docs/CAPABILITIES.md) — source of truth for the supported surface
- [Architecture](docs/ARCHITECTURE.md) · [Engineering specification](docs/ENGINEERING_SPECIFICATION.md)
- [Testing](docs/TESTING.md) · [Deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md)
- [OpenAPI contract](docs/openapi.yaml) · [Security policy](SECURITY.md)

## License

Personal portfolio project by SURYA SUJIT S. All rights reserved.


## Verified frontend walkthrough

These actual local React frontend captures show the public landing and its interactive progress presentation. The displayed learner and numbers are illustrative UI examples, not actual enrolled users or production analytics. This public-page preview did not authenticate or call paid providers.

![Local public landing screen](docs/media/demo-landing.jpg)

![Illustrative learning progress presentation](docs/media/demo-progress-preview.jpg)


## Verified full-stack learner and role walkthrough

The actual application was run locally with a disposable PostgreSQL database and password-protected Redis, then verified at the corrected server startup order. A fictional student registered, signed in, enrolled in a published course, completed a lesson, submitted a graded quiz (100% in this one-question example), returned to the persisted dashboard and signed out. Separate fictional instructor and admin accounts exercised their distinct role-specific dashboards and administrative course/user views. No production records were used. AI, email and external storage integrations are not exercised by this walkthrough.

![Actual student quiz result](docs/media/demo-student-quiz-result.jpg)

![Actual instructor workspace](docs/media/demo-instructor-dashboard.jpg)

![Actual administrator user-management view](docs/media/demo-admin-users.jpg)


### Verified instructor and administrator actions

After the workspace autosave repair, an actual instructor created a new draft, saved its subtitle and title through the real API, then reloaded the editor and found both persisted in PostgreSQL. In that disposable role-training database an administrator deactivated a fictional student, confirmed the state after refresh, and the student received HTTP 401 on a genuine login attempt. The administrator restored the same account; the student then signed in and the protected dashboard loaded successfully. No real users or provider services were affected.

![Instructor draft title and subtitle persisted after reload](docs/media/demo-instructor-saved-draft.jpg)

![Administrator deactivated fictional student](docs/media/demo-admin-deactivated-student.jpg)

![Administrator restored fictional student](docs/media/demo-admin-restored-student.jpg)
