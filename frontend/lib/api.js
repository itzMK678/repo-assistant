const API_URL =
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:5000";

export async function apiFetch(
  endpoint,
  options = {},
  fallbackMessage = "Request failed."
) {
  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.message || fallbackMessage);
  }

  return data;
}

export function getGithubLoginUrl() {
  return `${API_URL}/api/github/login`;
}

export async function getRepositories() {
  return apiFetch("/api/github/repos");
}

export async function logoutGithub() {
  return apiFetch("/api/github/logout", { method: "POST" });
}

export async function getHealth() {
  return apiFetch("/api/health");
}

function repoBasePath(owner, repo) {
  return `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export async function analyzeRepository(owner, repo) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/analyze`,
    {},
    "Failed to analyze repository."
  );
}

export async function getRepositoryFiles(owner, repo) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/files`,
    {},
    "Failed to get repository files."
  );
}

export async function readRepositoryFile(owner, repo, path) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/file?path=${encodeURIComponent(path)}`,
    {},
    "Failed to read repository file."
  );
}

export async function getRepositoryAssets(owner, repo) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/assets`,
    {},
    "Failed to load repository image assets."
  );
}

export async function searchRepository(owner, repo, query) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/search?q=${encodeURIComponent(query)}`,
    {},
    "Failed to search repository."
  );
}

export async function detectProjectType(owner, repo) {
  return apiFetch(
    `${repoBasePath(owner, repo)}/project-type`,
    {},
    "Failed to detect project type."
  );
}

export async function runAgentTask({ task, repository, files }) {
  return apiFetch("/api/agent/run", {
    method: "POST",
    body: JSON.stringify({
      task,
      repository,
      files,
    }),
  });
}

export async function getPreviewAssets(sessionId) {
  return apiFetch(
    `/api/agent/preview-assets/${encodeURIComponent(sessionId)}`,
    {},
    "Failed to load preview assets."
  );
}

export async function publishChanges({
  owner,
  repo,
  branchName,
  title,
  summary,
  files,
}) {
  return apiFetch("/api/agent/publish", {
    method: "POST",
    body: JSON.stringify({
      owner,
      repo,
      branchName,
      title,
      summary,
      files,
    }),
  });
}
