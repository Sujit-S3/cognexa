# Cognexa

**Computer Science & Systems Engineering Student | Full-Stack & AI Developer**

## 1. What the project is
Cognexa is a modern, scalable Learning Management System (LMS) designed for educational institutions, instructors, and learners. It features an AI-assisted learning gateway and an intuitive workspace that supports comprehensive course authoring, enrollments, and interactive assessments.

## 2. What problem it solves
Legacy LMS platforms often suffer from clunky course-building experiences and lack integrated AI capabilities for students. Cognexa solves this by providing a highly interactive, drag-and-drop curriculum builder with optimistic concurrency and debounced autosaves. It also safely integrates an AI tutor that assists learners in real-time, keeping API credentials secure on the backend.

## 3. What I personally built
I engineered the entire platform using a modern Turborepo stack, including:
- A responsive React 19 frontend utilizing TanStack Query for state management and caching.
- An advanced curriculum builder with drag-and-drop lesson reordering, supporting seven different lesson types and dynamic quiz rubrics.
- A secure Node.js/Express backend that proxies AI requests and manages user state through a robust MongoDB schema.
- An authentication system utilizing rotating, opaque refresh tokens stored in secure `HttpOnly` cookies.

## 4. Main features
- **Instructor Workspace:** Complete authoring workflow with debounced autosave, optimistic concurrency, and direct Cloudinary media uploads.
- **Advanced Curriculum Builder:** Nested drag-and-drop ordering, rich-text lesson types, quizzes, and assignment rubrics.
- **AI-Assisted Learning:** Authenticated AI gateway for intelligent tutoring without exposing provider credentials to the client browser.
- **Durable Sessions:** Rotating opaque refresh tokens with robust device session management.
- **Role-Based Access Control:** Differentiated capabilities for Admins, Instructors, and Students.
- **Performance Optimized:** Route-split frontend designed with a strict bundle budget.

## 5. Architecture
Cognexa uses a modular monolith backend and a modern React frontend, communicating via a versioned REST API. The codebase is managed within a Turborepo monorepo.
```mermaid
graph TD
    Client[Client Browser (Vite/React)] -->|REST| API[Node.js / Express API]
    API --> DB[(MongoDB Replica Set)]
    API --> AIProvider[AI Model Provider]
    API --> CDN[Cloudinary CDN]
```

## 6. Technology stack
- **Frontend (`web/`):** React 19, Vite, TypeScript, React Router, TanStack Query, Zustand, Tailwind CSS
- **Backend (`Server/src/`):** Node.js, Express, TypeScript, Zod, Pino
- **Database:** MongoDB (Mongoose)
- **Tooling:** Turborepo, pnpm
- **Security:** Helmet, `HttpOnly` cookies, bcrypt

## 7. Demo
*(Add Live Demo link here if available)*

## 8. Screenshots
*(Add screenshots of the Instructor Workspace, Curriculum Builder, and Course Player here)*

## 9. Installation
```bash
git clone https://github.com/Sujit-S3/cognexa.git
cd cognexa

# Enable corepack and install dependencies
corepack enable
pnpm install
```

## 10. Environment variables
Copy the example environment files and configure them:
```bash
copy Server\.env.example Server\.env
copy web\.env.example web\.env
```
Ensure `SECRET_KEY` in `Server/.env` is a random string of at least 32 characters. Do not use placeholder values in production.

## 11. Testing
Quality gates and tests are managed via Turborepo:
```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter web test:e2e

# Run the complete CI quality gate locally
pnpm quality
```

## 12. Deployment
You can run the entire Turborepo stack simultaneously for local development:
```bash
pnpm dev
```
Alternatively, use Docker Compose:
```bash
$env:SECRET_KEY="your-32-character-secret"
docker compose up --build
```
The web app runs on `http://localhost:5173` and the API runs on `http://localhost:4000`.

### Single-service hosted pilot (same origin)

Build from the repository root using `docker/hosted.Dockerfile`. The image serves the built React
application and the existing versioned Express API from one origin, preserving the host-only
HttpOnly SameSite=Lax refresh cookie. The hosted shell rejects indexing until the owner verifies
the public deployment. It does not change the API-only or existing Compose/Kubernetes setup.

Use a dedicated empty MongoDB replica database and a scoped database account, isolated TLS Redis,
a verified SMTP sender, and dedicated Cloudinary credentials. For a Render Free service, use
an SMTP provider supporting STARTTLS on port 2525; common SMTP ports are blocked. Specify
`CLIENT_URL` and `CORS_ALLOWED_ORIGINS` as the exact assigned HTTPS website origin, leave
`COOKIE_DOMAIN` unset, generate separate strong `SECRET_KEY` and `METRICS_AUTH_TOKEN` values,
set `REDIS_URL` and `MONGODB_ATLAS_URI`, and enter the SMTP and Cloudinary credential groups
from `Server/.env.example` only in the provider's private environment dashboard. Keep
`REDIS_REQUIRED=true` and `COOKIE_SECURE=true`. Enable `ai_tutor` only with the genuine
AI gateway URL and key; otherwise use an empty `FEATURE_FLAGS` value and report AI unavailable.
Set `COMMIT_SHA` to the reviewed commit if the hosting platform does not supply
`RENDER_GIT_COMMIT`. The container applies existing additive migrations before startup; it does
not seed privileged users. Deploy a single instance only. Health probe: `/health/ready`; verify
database and Redis connected, then exercise login, reload, logout, actual email and uploads.
Free-tier quotas and cold starts make this a small pilot, not a production SLA.
