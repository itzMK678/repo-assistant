const GITHUB_API_URL = "https://api.github.com";

export async function githubRequest(
  endpoint,
  accessToken,
  options = {}
) {
  const token = typeof accessToken === "string" ? accessToken.trim() : "";
  if (!token) {
    const error = new Error("GitHub access token is required.");
    error.status = 401;
    error.statusCode = 401;
    throw error;
  }

  const response = await fetch(
    `${GITHUB_API_URL}${endpoint}`,
    {
      ...options,

      headers: {
        Accept: "application/vnd.github+json",

        Authorization: `Bearer ${token}`,

        "X-GitHub-Api-Version": "2022-11-28",

        ...(options.headers || {}),
      },
    }
  );

  const text = await response.text();

  let data;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const error = new Error(
      response.status === 401
        ? "GitHub authentication failed (401 Bad credentials). Please reconnect your GitHub account."
        : data?.message ||
          `GitHub API request failed with ${response.status}`
    );

    error.status = response.status;
    error.statusCode = response.status;
    error.githubData = data;

    throw error;
  }

  return data;
}