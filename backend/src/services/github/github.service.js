
import axios from "axios";

import { pool } from "../../config/database.js";
import { env } from "../../config/env.js";
import { encrypt, decrypt } from "../../utils/crypto.js";
import {
  decodeGitHubFileContent,
  getFileExtension,
  isBinaryExtension,
} from "../../utils/repository.utils.js";

/* =========================================================
   GitHub API Client
   ========================================================= */

const GITHUB_API_URL = "https://api.github.com";

function buildSanitizedGitHubError(axiosError) {
  const status = axiosError?.response?.status || axiosError?.statusCode || 500;
  const githubMessage = axiosError?.response?.data?.message;
  const rateRemaining = axiosError?.response?.headers?.["x-ratelimit-remaining"];

  let message = githubMessage || axiosError?.message || "GitHub API request failed.";
  let code = "GITHUB_API_ERROR";

  if (status === 401) {
    message =
      "GitHub authentication failed (401 Bad credentials). Please reconnect your GitHub account.";
    code = "GITHUB_BAD_CREDENTIALS";
  } else if (status === 403 && rateRemaining === "0") {
    message = "GitHub API rate limit exceeded. Please try again later.";
    code = "GITHUB_RATE_LIMIT";
  } else if (status === 404) {
    message = githubMessage || "GitHub resource not found.";
    code = "GITHUB_NOT_FOUND";
  } else if (status === 409) {
    message = githubMessage || "GitHub repository conflict.";
    code = "GITHUB_CONFLICT";
  }

  const sanitized = new Error(message);
  sanitized.status = status;
  sanitized.statusCode = status;
  sanitized.code = code;
  // Preserve minimal response metadata without config/headers/Authorization
  if (axiosError?.response) {
    sanitized.response = {
      status,
      data: axiosError.response.data,
    };
  }
  return sanitized;
}

function createGitHubClient(accessToken) {
  const token = typeof accessToken === "string" ? accessToken.trim() : "";
  if (!token) {
    const err = new Error("GitHub access token is required");
    err.status = 401;
    err.statusCode = 401;
    err.code = "GITHUB_AUTH_REQUIRED";
    throw err;
  }

  const client = axios.create({
    baseURL: process.env.GITHUB_API_URL || GITHUB_API_URL,

    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },

    timeout: 15000,
  });

  client.interceptors.response.use(
    (response) => response,
    (error) => Promise.reject(buildSanitizedGitHubError(error))
  );

  return client;
}


/* =========================================================
   GitHub OAuth
   ========================================================= */

/**
 * Create GitHub OAuth authorization URL.
 */
export function getGithubAuthorizationUrl(state) {
  const params = new URLSearchParams({
    client_id: env.github.clientId,
    redirect_uri: env.github.callbackUrl,
    scope: "read:user repo",
    state,
  });

  return (
    "https://github.com/login/oauth/authorize?" +
    params.toString()
  );
}


/**
 * Exchange GitHub OAuth authorization code
 * for an access token.
 */
export async function exchangeCodeForToken(code) {
  const response = await fetch(
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",

      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        client_id: env.github.clientId,
        client_secret: env.github.clientSecret,
        code,
        redirect_uri: env.github.callbackUrl,
      }),
    }
  );

  const data = await response.json();

  if (!response.ok || data.error || !data.access_token) {
    const error = new Error(
      data.error_description ||
        data.error ||
        "Failed to exchange GitHub OAuth code."
    );

    error.status = 400;
    error.statusCode = 400;

    throw error;
  }

  return data;
}


/**
 * Get authenticated GitHub user.
 */
export async function getGithubUser(accessToken) {
  const github = createGitHubClient(accessToken);

  const response = await github.get("/user");

  return response.data;
}


/* =========================================================
   GitHub Account Database
   ========================================================= */

/**
 * Save or update a user's GitHub account.
 */
export async function saveGithubAccount({
  userId,
  githubUser,
  tokenData,
}) {
  const encryptedAccessToken = encrypt(
    tokenData.access_token
  );

  const encryptedRefreshToken =
    tokenData.refresh_token
      ? encrypt(tokenData.refresh_token)
      : null;

  const expiresAt = tokenData.expires_in
    ? new Date(
        Date.now() +
          tokenData.expires_in * 1000
      )
    : null;

  const refreshExpiresAt =
    tokenData.refresh_token_expires_in
      ? new Date(
          Date.now() +
            tokenData.refresh_token_expires_in *
              1000
        )
      : null;

  const scopes = tokenData.scope
    ? tokenData.scope.split(",")
    : [];


  /*
   * Check whether this user already has
   * a GitHub account connected.
   */
  const existingAccount = await pool.query(
    `
    SELECT id
    FROM github_accounts
    WHERE user_id = $1
    LIMIT 1
    `,
    [userId]
  );


  /*
   * User already has a GitHub account.
   * Replace it with the newly authenticated account.
   */
  if (existingAccount.rows.length > 0) {
    const result = await pool.query(
      `
      UPDATE github_accounts
      SET
        github_user_id = $2,
        github_login = $3,
        github_name = $4,
        github_avatar_url = $5,
        access_token_encrypted = $6,
        refresh_token_encrypted = $7,
        token_expires_at = $8,
        refresh_token_expires_at = $9,
        scopes = $10,
        updated_at = NOW()
      WHERE user_id = $1
      RETURNING *
      `,
      [
        userId,
        githubUser.id,
        githubUser.login,
        githubUser.name,
        githubUser.avatar_url,
        encryptedAccessToken,
        encryptedRefreshToken,
        expiresAt,
        refreshExpiresAt,
        scopes,
      ]
    );

    return result.rows[0];
  }


  /*
   * Check whether this GitHub account belongs
   * to another RepoAssistant user.
   */
  const githubAccount = await pool.query(
    `
    SELECT id, user_id
    FROM github_accounts
    WHERE github_user_id = $1
    LIMIT 1
    `,
    [githubUser.id]
  );

  if (githubAccount.rows.length > 0) {
    const error = new Error(
      "This GitHub account is already connected to another RepoAssistant account."
    );

    error.status = 409;

    throw error;
  }


  /*
   * Create a new GitHub connection.
   */
  const result = await pool.query(
    `
    INSERT INTO github_accounts (
      user_id,
      github_user_id,
      github_login,
      github_name,
      github_avatar_url,
      access_token_encrypted,
      refresh_token_encrypted,
      token_expires_at,
      refresh_token_expires_at,
      scopes,
      updated_at
    )
    VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9, $10, NOW()
    )
    RETURNING *
    `,
    [
      userId,
      githubUser.id,
      githubUser.login,
      githubUser.name,
      githubUser.avatar_url,
      encryptedAccessToken,
      encryptedRefreshToken,
      expiresAt,
      refreshExpiresAt,
      scopes,
    ]
  );

  return result.rows[0];
}


/**
 * Refresh an expiring GitHub OAuth access token using a refresh token.
 */
export async function refreshGithubAccessToken(userId, refreshToken) {
  const response = await fetch(
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: env.github.clientId,
        client_secret: env.github.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    }
  );

  const data = await response.json();

  if (!response.ok || data.error || !data.access_token) {
    const error = new Error(
      "GitHub access token has expired. Please reconnect your GitHub account."
    );
    error.status = 401;
    error.statusCode = 401;
    error.code = "GITHUB_TOKEN_EXPIRED";
    throw error;
  }

  const encryptedAccessToken = encrypt(data.access_token);
  const encryptedRefreshToken = data.refresh_token
    ? encrypt(data.refresh_token)
    : null;
  const expiresAt = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000)
    : null;
  const refreshExpiresAt = data.refresh_token_expires_in
    ? new Date(Date.now() + data.refresh_token_expires_in * 1000)
    : null;

  await pool.query(
    `
    UPDATE github_accounts
    SET
      access_token_encrypted = $2,
      refresh_token_encrypted = COALESCE($3, refresh_token_encrypted),
      token_expires_at = $4,
      refresh_token_expires_at = COALESCE($5, refresh_token_expires_at),
      updated_at = NOW()
    WHERE user_id = $1
    `,
    [
      userId,
      encryptedAccessToken,
      encryptedRefreshToken,
      expiresAt,
      refreshExpiresAt,
    ]
  );

  return data.access_token;
}


/**
 * Get decrypted GitHub access token.
 */
export async function getGithubAccessToken(userId) {
  const result = await pool.query(
    `
    SELECT
      access_token_encrypted,
      refresh_token_encrypted,
      token_expires_at,
      refresh_token_expires_at
    FROM github_accounts
    WHERE user_id = $1
    LIMIT 1
    `,
    [userId]
  );

  const account = result.rows[0];
  if (!account) {
    const error = new Error(
      "GitHub account is not connected."
    );
    error.status = 401;
    error.statusCode = 401;
    error.code = "GITHUB_NOT_CONNECTED";
    throw error;
  }

  const isExpired =
    account.token_expires_at &&
    new Date(account.token_expires_at).getTime() <= Date.now() + 60_000;

  if (isExpired) {
    const refreshExpired =
      account.refresh_token_expires_at &&
      new Date(account.refresh_token_expires_at).getTime() <= Date.now();

    if (account.refresh_token_encrypted && !refreshExpired) {
      let decryptedRefresh;
      try {
        decryptedRefresh = decrypt(account.refresh_token_encrypted);
      } catch {
        const error = new Error(
          "GitHub credentials are invalid. Please reconnect your GitHub account."
        );
        error.status = 401;
        error.statusCode = 401;
        error.code = "GITHUB_TOKEN_INVALID";
        throw error;
      }
      return await refreshGithubAccessToken(userId, decryptedRefresh);
    }

    const error = new Error(
      "GitHub access token has expired. Please reconnect your GitHub account."
    );
    error.status = 401;
    error.statusCode = 401;
    error.code = "GITHUB_TOKEN_EXPIRED";
    throw error;
  }

  try {
    const token = decrypt(account.access_token_encrypted);
    if (!token) {
      throw new Error("Empty token");
    }
    return token;
  } catch {
    const error = new Error(
      "GitHub credentials are invalid. Please reconnect your GitHub account."
    );
    error.status = 401;
    error.statusCode = 401;
    error.code = "GITHUB_TOKEN_INVALID";
    throw error;
  }
}


/* =========================================================
   GitHub Repository Operations
   ========================================================= */

/**
 * Get repository information.
 */
export async function getRepository({
  accessToken,
  owner,
  repo,
}) {
  const github = createGitHubClient(accessToken);

  const response = await github.get(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  );

  return response.data;
}


/**
 * Get the default branch of a repository.
 */
export async function getDefaultBranch({
  accessToken,
  owner,
  repo,
}) {
  const repository = await getRepository({
    accessToken,
    owner,
    repo,
  });

  return repository.default_branch;
}


/**
 * Get the complete Git tree recursively.
 * Gracefully handles empty repositories (GitHub 409 Conflict).
 */
export async function getRepositoryTree({
  accessToken,
  owner,
  repo,
  branch,
  client,
}) {
  if (!branch) {
    return {
      sha: null,
      url: null,
      tree: [],
      truncated: false,
      empty: true,
    };
  }

  const github = client || createGitHubClient(accessToken);

  try {
    const response = await github.get(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}`,
      {
        params: {
          recursive: "1",
        },
      }
    );

    const data = response.data || {};
    const tree = Array.isArray(data.tree)
      ? data.tree.map((item) => ({
          path: item.path,
          mode: item.mode,
          type: item.type,
          sha: item.sha,
          size: item.size,
          url: item.url,
        }))
      : [];

    return {
      sha: data.sha || null,
      url: data.url || null,
      tree,
      truncated: Boolean(data.truncated),
      empty: false,
    };
  } catch (error) {
    const status = error.statusCode || error.status || error.response?.status;
    if (status === 409) {
      return {
        sha: null,
        url: null,
        tree: [],
        truncated: false,
        empty: true,
      };
    }
    throw error;
  }
}


/**
 * Read a Git blob by SHA (supports files up to 100 MB).
 */
export async function getRepositoryBlob({
  accessToken,
  owner,
  repo,
  sha,
  client,
}) {
  const github = client || createGitHubClient(accessToken);

  const response = await github.get(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`
  );

  return response.data;
}


/**
 * Read one file from a repository.
 * Falls back to the Git Blobs API when the Contents API omits content (e.g. >1MB files).
 */
export async function getRepositoryFile({
  accessToken,
  owner,
  repo,
  path,
  branch,
  client,
}) {
  const github = client || createGitHubClient(accessToken);

  const cleanPath = path ? path.replace(/^\/+/, "") : "";

  const encodedPath = cleanPath
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  const response = await github.get(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
    {
      params: branch ? { ref: branch } : undefined,
    }
  );

  const data = response.data;

  if (
    data &&
    !Array.isArray(data) &&
    data.type === "file" &&
    !data.content &&
    data.size > 0 &&
    data.sha
  ) {
    const blob = await getRepositoryBlob({
      accessToken,
      owner,
      repo,
      sha: data.sha,
      client: github,
    });

    return {
      ...data,
      content: blob?.content ?? data.content,
      encoding: blob?.encoding ?? data.encoding,
    };
  }

  return data;
}


/**
 * Fetch and decode source file contents for a list of tree items.
 * Prefers Git Blobs API when blob SHA is available, falling back to Contents API.
 */
export async function fetchRepositoryFilesContent({
  accessToken,
  owner,
  repo,
  branch,
  items = [],
  maxFiles = 100,
  maxFileSizeBytes = 512 * 1024,
  concurrency = 10,
  client,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const github = client || createGitHubClient(accessToken);

  const eligible = items
    .filter((item) => item?.path && !isBinaryExtension(item.path))
    .filter((item) => item.size === undefined || item.size <= maxFileSizeBytes)
    .slice(0, maxFiles);

  const results = [];

  for (let i = 0; i < eligible.length; i += concurrency) {
    const batch = eligible.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (item) => {
        try {
          let fileData;
          if (item.sha) {
            fileData = await getRepositoryBlob({
              accessToken,
              owner,
              repo,
              sha: item.sha,
              client: github,
            });
          } else {
            fileData = await getRepositoryFile({
              accessToken,
              owner,
              repo,
              path: item.path,
              branch,
              client: github,
            });
          }

          const content = decodeGitHubFileContent(fileData);
          if (content === null) {
            return null;
          }

          return {
            path: item.path,
            sha: item.sha || fileData?.sha || null,
            size: item.size ?? fileData?.size ?? Buffer.byteLength(content, "utf8"),
            extension: getFileExtension(item.path),
            content,
          };
        } catch (err) {
          const status = err.statusCode || err.status || err.response?.status;
          if (status === 401) {
            throw err;
          }
          return null;
        }
      })
    );

    for (const entry of batchResults) {
      if (entry) {
        results.push(entry);
      }
    }
  }

  return results;
}


const PREVIEW_IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif",
]);

const PREVIEW_VIDEO_EXTENSIONS = new Set([
  "mp4", "webm", "ogg", "mov",
]);

/**
 * Fetch binary image and video assets from a GitHub repository as raw Buffers
 * so they can be written cleanly into the temporary agent workspace.
 */
export async function fetchRepositoryImageAssets({
  accessToken,
  owner,
  repo,
  branch,
  items = [],
  maxAssets = 60,
  maxAssetSizeBytes = 15 * 1024 * 1024,
  maxTotalBytes = 32 * 1024 * 1024,
  concurrency = 10,
  client,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const github = client || createGitHubClient(accessToken);

  const imageCandidates = items.filter((item) => {
    const ext = getFileExtension(item?.path);
    return ext && (PREVIEW_IMAGE_EXTENSIONS.has(ext) || PREVIEW_VIDEO_EXTENSIONS.has(ext));
  });

  const videoCandidates = imageCandidates.filter((item) =>
    PREVIEW_VIDEO_EXTENSIONS.has(getFileExtension(item?.path))
  );

  const oversized = imageCandidates.filter(
    (item) => item.size !== undefined && item.size > maxAssetSizeBytes
  );
  if (oversized.length > 0) {
    console.warn(
      `[PREVIEW-ASSETS] Skipped ${oversized.length} oversized media asset(s) (>${maxAssetSizeBytes} bytes):`,
      oversized.map((item) => `${item.path} (${item.size} bytes)`)
    );
  }

  const eligible = imageCandidates
    .filter((item) => item.size === undefined || item.size <= maxAssetSizeBytes)
    .slice(0, maxAssets);

  console.log(
    `[PREVIEW-ASSETS] fetchRepositoryImageAssets: ${items.length} tree items -> ${imageCandidates.length} media candidate(s) (${videoCandidates.length} video), ${eligible.length} eligible`
  );

  const results = [];
  let totalBytes = 0;

  for (let i = 0; i < eligible.length; i += concurrency) {
    if (totalBytes >= maxTotalBytes) break;
    const batch = eligible.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (item) => {
        try {
          let fileData;
          if (item.sha) {
            fileData = await getRepositoryBlob({
              accessToken,
              owner,
              repo,
              sha: item.sha,
              client: github,
            });
          } else {
            fileData = await getRepositoryFile({
              accessToken,
              owner,
              repo,
              path: item.path,
              branch,
              client: github,
            });
          }

          if (!fileData?.content || fileData.encoding !== "base64") {
            console.warn(
              `[PREVIEW-ASSETS] Skipping ${item.path}: unexpected encoding=${fileData?.encoding || "none"} hasContent=${Boolean(fileData?.content)}`
            );
            return null;
          }

          const cleanBase64 = String(fileData.content).replace(/\s+/g, "");
          const buffer = Buffer.from(cleanBase64, "base64");
          if (buffer.length > maxAssetSizeBytes) {
            console.warn(
              `[PREVIEW-ASSETS] Skipping ${item.path}: decoded buffer ${buffer.length} bytes > ${maxAssetSizeBytes}`
            );
            return null;
          }

          return {
            path: item.path,
            size: buffer.length,
            buffer,
          };
        } catch (err) {
          const status = err.statusCode || err.status || err.response?.status;
          console.warn(
            `[PREVIEW-ASSETS] Failed to fetch image ${item.path}: status=${status || "unknown"} ${err.message}`
          );
          if (status === 401) {
            throw err;
          }
          return null;
        }
      })
    );

    for (const entry of batchResults) {
      if (entry && totalBytes + entry.size <= maxTotalBytes) {
        results.push(entry);
        totalBytes += entry.size;
      }
    }
  }

  return results;
}


/**
 * Search code inside a GitHub repository.
 */
export async function searchRepositoryCode({
  accessToken,
  owner,
  repo,
  query,
}) {
  const github = createGitHubClient(accessToken);

  const response = await github.get(
    "/search/code",
    {
      params: {
        q: `${query} repo:${owner}/${repo}`,
      },
    }
  );

  return response.data;
}


/* =========================================================
   User Repositories
   ========================================================= */

/**
 * Get repositories belonging to/authenticated
 * GitHub user.
 */
export async function getRepositories(
  userId,
  page = 1
) {
  const accessToken =
    await getGithubAccessToken(userId);

  const github = createGitHubClient(
    accessToken
  );

  const response = await github.get(
    "/user/repos",
    {
      params: {
        per_page: 100,
        page,
        sort: "updated",
        direction: "desc",
      },
    }
  );

  return response.data.map((repo) => ({
    id: repo.id,

    name: repo.name,

    fullName: repo.full_name,

    owner: repo.owner.login,

    description: repo.description,

    private: repo.private,

    defaultBranch:
      repo.default_branch,

    htmlUrl:
      repo.html_url,

    language:
      repo.language,

    updatedAt:
      repo.updated_at,

    permissions:
      repo.permissions || null,
  }));
}

/* =========================================================
   GitHub Branching, Commits, and Pull Requests
   ========================================================= */

/**
 * Create a new branch from a base branch
 */
export async function createBranch({
  accessToken,
  owner,
  repo,
  branchName,
  baseBranch,
}) {
  const github = createGitHubClient(accessToken);
  const base = baseBranch || (await getDefaultBranch({ accessToken, owner, repo }));

  const refRes = await github.get(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(base)}`
  );
  const baseSha = refRes.data?.object?.sha;

  if (!baseSha) {
    throw new Error(`Could not find base branch ${base} on ${owner}/${repo}`);
  }

  const createRefRes = await github.post(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
    {
      ref: `refs/heads/${branchName}`,
      sha: baseSha,
    }
  );

  return createRefRes.data;
}

/**
 * Commit files to a specific branch on GitHub
 */
export async function commitAndPushFiles({
  accessToken,
  owner,
  repo,
  branchName,
  files = [],
  commitMessage = "Apply AI Agent changes via RepoAssistant",
}) {
  const github = createGitHubClient(accessToken);
  const results = [];

  for (const file of files) {
    if (!file?.path) continue;

    const encodedFilePath = file.path
      .split("/")
      .map(encodeURIComponent)
      .join("/");

    let existingSha;
    try {
      const existing = await github.get(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedFilePath}?ref=${encodeURIComponent(branchName)}`
      );
      existingSha = existing.data?.sha;
    } catch {
      // File does not exist yet (creating brand new file)
    }

    if (file.status === "deleted") {
      if (!existingSha) {
        continue;
      }

      await github.delete(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedFilePath}`,
        {
          data: {
            message: `${commitMessage}: delete ${file.path}`,
            sha: existingSha,
            branch: branchName,
          },
        }
      );

      results.push({
        path: file.path,
        status: "deleted",
        sha: null,
      });
      continue;
    }

    const contentBase64 = Buffer.from(file.content ?? "").toString("base64");

    const putRes = await github.put(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedFilePath}`,
      {
        message: `${commitMessage}: ${file.path}`,
        content: contentBase64,
        branch: branchName,
        sha: existingSha,
      }
    );

    results.push({
      path: file.path,
      status: file.status || (existingSha ? "modified" : "added"),
      sha: putRes.data?.content?.sha,
    });
  }

  return results;
}

/**
 * Create a GitHub Pull Request
 */
export async function createPullRequest({
  accessToken,
  owner,
  repo,
  title,
  body,
  head,
  base,
}) {
  const github = createGitHubClient(accessToken);
  const baseBranch = base || (await getDefaultBranch({ accessToken, owner, repo }));

  const response = await github.post(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    {
      title: title || "AI Agent proposed improvements",
      body: body || "Changes generated, tested in sandbox, and verified by RepoAssistant AI Agent.",
      head,
      base: baseBranch,
    }
  );

  return {
    id: response.data.id,
    number: response.data.number,
    htmlUrl: response.data.html_url,
    title: response.data.title,
    body: response.data.body,
    head: response.data.head?.ref,
    base: response.data.base?.ref,
    state: response.data.state,
  };
}

