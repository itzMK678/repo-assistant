# RepoAssistant

**RepoAssistant** is an autonomous AI Software Engineer Agent web application that connects to your GitHub account, analyzes repositories, executes coding tasks inside an isolated Docker sandbox, presents code diffs for human review, and opens Pull Requests upon approval.

---

## Features

### 1. GitHub Integration & Secure Authentication
- **GitHub OAuth 2.0**: Authenticate with GitHub to access public and private repositories.
- **Session & Token Security**: Sessions are tracked via HTTP-only cookies and hashed tokens in PostgreSQL; GitHub access and refresh tokens are stored encrypted (`access_token_encrypted`, `refresh_token_encrypted`) using `pgcrypto`.
- **Automated Git Workflow**: Creates a task branch (`repoassistant/task-...`), commits modified files, pushes changes, and opens a GitHub Pull Request via the GitHub REST API.

### 2. Repository Analyzer
- Inspects repository metadata, file trees, and code statistics.
- Automatically detects project types (`nextjs`, `vite`, `node`, `python`, `java-maven`, `go`, `rust`, `dotnet`).
- Supports listing repository files, reading individual file contents, and searching code across a repository.

### 3. Autonomous AI Agent & Tooling
- Uses an OpenAI-compatible LLM provider (`nebius` provider configured via `NEBIUS_BASE_URL`, `NEBIUS_API_KEY`, and `NEBIUS_MODEL`).
- Runs an iterative tool-calling loop with **Zod-validated** tool arguments across 10 built-in tools:
  - **Discovery**: `list_files`, `read_file`, `search_code`, `find_file`
  - **File Editing**: `create_file`, `write_file`, `delete_file`
  - **Execution**: `run_command`, `run_tests`, `run_build`
- **Built-in Guardrails & Limits**: Enforces configurable caps on iterations, tool calls, command executions, total execution time, output size, changed files, and file size.

### 4. Isolated Docker Sandbox
- Executes commands, builds, and tests inside ephemeral Docker containers (`repoassistant-sandbox-node`, built on `node:22-bookworm` with `git`) via `dockerode`.
- **Security Hardening**:
  - `NetworkMode: "none"` (no internet or local network access)
  - `ReadonlyRootfs: true` (read-only root filesystem, with `/tmp` mounted as `rw,nosuid,nodev,noexec,size=64m`)
  - `CapDrop: ["ALL"]` and `no-new-privileges:true`
  - Resource limits for memory, CPU, PIDs, and execution timeout with automatic container removal.

### 5. Web Dashboard (Next.js)
- **Dashboard (`/dashboard`)**: View backend/database health, browse authorized repositories, and run the Repository Analyzer and AI Agent Task Runner.
- **Task Runner**: Enter natural language coding tasks (or pick quick suggestions), track execution steps, inspect `stdout`/`stderr` from Docker tool runs, and view line-by-line code diffs.
- **Approval & Git Workflow (`/dashboard/git`)**: Review proposed diffs, customize the PR title/summary, and approve changes before pushing to GitHub.
- **Testing View (`/dashboard/testing`)**: Dedicated dashboard view for verification and testing status.

---

## How It Works

```text
User (Next.js UI :3000)
   │
   ▼
Express API (:5000) ◄──► PostgreSQL / Neon (users, sessions, encrypted tokens)
   │
   ├──► GitHub API (OAuth, repo trees/files, branches, commits, PRs)
   ├──► LLM Provider (OpenAI-compatible /chat/completions with tool calling)
   └──► Docker Daemon (isolated /workspace sandbox for builds & tests)
```

1. **Authenticate & Select Repo**: Sign in with GitHub on the frontend and select a repository from `/dashboard`.
2. **Prepare Workspace**: When you submit a task to `POST /api/agent/run`, the backend creates a temporary local workspace directory and fetches repository files via the GitHub API.
3. **Agent Execution Loop**: The agent inspects files, makes edits in the local workspace, and invokes `run_tests` / `run_build` / `run_command` inside a mounted Docker container (`/workspace`), iterating until the task is complete or limits are reached.
4. **Review Diffs**: The backend returns the final summary, tool execution logs, and modified files to the frontend for inspection in the Diff Viewer.
5. **Approve & Publish**: Clicking **Approve & Push to GitHub** calls `POST /api/agent/publish`, which creates a new branch, commits the approved files, and opens a Pull Request.

---

## Project Structure

```text
repo-assistant/
├── backend/                  # Express 5 API, AI agent loop, GitHub & Docker services
│   ├── src/
│   │   ├── config/           # Environment & PostgreSQL connection
│   │   ├── controllers/      # Route handlers (agent, github, repository, sandbox, health)
│   │   ├── middleware/       # Auth & error handling middleware
│   │   ├── routes/           # Express API routes
│   │   ├── services/         # Agent, GitHub, repository analyzer, sandbox, session, user
│   │   └── utils/            # Crypto, GitHub, logging, repository helpers
│   └── test/                 # Phase 5 & Phase 8 tests, demo script, verification checklist
├── database/
│   └── schema.sql            # PostgreSQL schema (users, github_accounts, sessions)
├── frontend/                 # Next.js 16 + React 19 + Tailwind CSS v4 web app
│   ├── app/                  # App Router pages (/, /dashboard, /dashboard/git, /dashboard/testing)
│   ├── components/           # UI components (AgentTaskRunner, DiffViewer, RepositoryAnalyzer, etc.)
│   └── lib/                  # Frontend API client
└── sandbox-images/
    └── node/Dockerfile       # Docker image for isolated Node.js + Git execution
```

---

## API Endpoints

| Prefix | Endpoints | Description |
| :--- | :--- | :--- |
| `/api/health` | `GET /` | Service & PostgreSQL database health check |
| `/api/github` | `GET /login`, `GET /callback`, `GET /repos`, `POST /logout` | GitHub OAuth flow, repo listing, logout |
| `/api/repositories` | `GET /:owner/:repo/analyze`, `/files`, `/file`, `/search`, `/project-type` | Repository analysis & code search (auth required) |
| `/api/agent` | `POST /run`, `POST /publish` | Run AI coding agent & publish approved PRs |
| `/api/sandbox` | `GET /health`, `POST /run` | Docker daemon health check & direct sandbox execution |

---

## Getting Started

### Prerequisites
- **Node.js** (v22+ recommended) and **npm**
- **PostgreSQL** (local or Neon) initialized with `database/schema.sql`
- **Docker** (required for `run_tests`, `run_build`, and `run_command` sandbox execution)
- **GitHub OAuth App** credentials (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`)
- **OpenAI-compatible LLM API key** (`NEBIUS_BASE_URL`, `NEBIUS_API_KEY`, `NEBIUS_MODEL`)

### 1. Database Setup
Run `database/schema.sql` against your PostgreSQL database to create the `users`, `github_accounts`, and `sessions` tables.

### 2. Start Docker & Build the Sandbox Image
Start Docker before building the image or running agent tasks:
- **Windows / macOS**: Open **Docker Desktop** (or launch it from PowerShell on Windows):
  ```powershell
  Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
  ```
- **Linux**: Start the Docker daemon:
  ```bash
  sudo systemctl start docker
  ```

Verify Docker is running:
```bash
docker ps
```

Then build the sandbox image:
```bash
cd sandbox-images/node
docker build -t repoassistant-sandbox-node .
```

### 3. Configure Environment Variables
- **Backend** (`backend/.env` — see `backend/.env.example`):
  Configure `PORT`, `DATABASE_URL`, `FRONTEND_URL`, GitHub OAuth credentials, `SESSION_SECRET`, `ENCRYPTION_KEY`, Docker sandbox settings (`DOCKER_SANDBOX_IMAGE`, `SANDBOX_TIMEOUT_MS`, `SANDBOX_MEMORY_MB`, `SANDBOX_CPU_COUNT`, `SANDBOX_PIDS_LIMIT`), LLM settings (`AI_PROVIDER`, `NEBIUS_BASE_URL`, `NEBIUS_API_KEY`, `NEBIUS_MODEL`), and agent limits.
- **Frontend** (`frontend/.env.local` — see `frontend/.env.example`):
  ```env
  NEXT_PUBLIC_API_URL=http://localhost:5000
  ```

### 4. Install Dependencies & Run

**Backend** (runs on `http://localhost:5000`):
```bash
cd backend
npm install
npm run dev
```

**Frontend** (runs on `http://localhost:3000`):
```bash
cd frontend
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Tests & Scripts

From the `backend/` directory:

```bash
npm test            # Run Phase 5 tests (node test/phase5.test.js)
npm run test:phase8 # Run Phase 8 integration tests against running backend
npm run demo        # Run demo script (node test/demo.js)
```

From the `frontend/` directory:

```bash
npm run build       # Production Next.js build
npm run lint        # Run ESLint
```
