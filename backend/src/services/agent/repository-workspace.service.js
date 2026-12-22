import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";

import {
    getGithubAccessToken,
    getRepository,
    getRepositoryTree,
    fetchRepositoryFilesContent,
    fetchRepositoryImageAssets,
} from "../github/github.service.js";

import {
    resolveWorkspacePath,
    writeWorkspaceFile,
} from "./workspace.service.js";

import {
    isIgnoredPath,
    isImportantFile,
    isPotentialCodeFile,
    decodeGitHubFileContent,
} from "../../utils/repository.utils.js";

const MAX_REPO_FILES = 300;
const FETCH_CONCURRENCY = 10;

function assertSafeTempWorkspace(workspacePath) {
    const resolved = path.resolve(workspacePath);
    const tmpRoot = path.resolve(os.tmpdir());
    const relative = path.relative(tmpRoot, resolved);

    if (
        !relative ||
        relative.startsWith("..") ||
        path.isAbsolute(relative)
    ) {
        throw new Error(`Unsafe workspacePath: ${workspacePath}`);
    }

    return resolved;
}

/**
 * Prepares a persistent local workspace for the agent to work on.
 * Fetches repository files via Phase 2 GitHub service if repository is provided,
 * or initializes an empty/custom workspace.
 */
export async function prepareRepositoryWorkspace({
    repository,
    accessToken,
    userId,
    workspacePath,
    initialFiles = [],
}) {
    // If a workspacePath was provided, verify it is inside os.tmpdir()
    if (workspacePath) {
        const safePath = assertSafeTempWorkspace(workspacePath);
        await fs.mkdir(safePath, { recursive: true });
        return safePath;
    }

    const sessionId = crypto.randomUUID();
    const targetDir = await fs.mkdtemp(
        path.join(os.tmpdir(), `repoassistant-agent-${sessionId}-`)
    );

    // If initial files were provided, write them (decoding Base64 if needed)
    if (Array.isArray(initialFiles) && initialFiles.length > 0) {
        for (const file of initialFiles) {
            if (file?.path) {
                const content =
                    file.encoding === "base64"
                        ? decodeGitHubFileContent(file) ?? ""
                        : file.content ?? "";

                await writeWorkspaceFile({
                    workspacePath: targetDir,
                    filePath: file.path,
                    content,
                });
            }
        }
    }

    // If GitHub repository details are specified, fetch and write repo files
    if (repository?.owner && (repository?.name || repository?.repo)) {
        const owner = repository.owner;
        const repo = repository.name || repository.repo;

        let token = accessToken;
        if (!token && userId) {
            try {
                token = await getGithubAccessToken(userId);
            } catch (err) {
                // Token not found or not authenticated
                if (err.statusCode === 401) {
                    console.warn("GitHub authentication unavailable for workspace:", err.message);
                }
            }
        }

        if (token) {
            try {
                const repoInfo = await getRepository({
                    accessToken: token,
                    owner,
                    repo,
                });

                const branch = repository.branch || repoInfo.default_branch;

                const treeData = await getRepositoryTree({
                    accessToken: token,
                    owner,
                    repo,
                    branch,
                });

                const blobs = (treeData?.tree || []).filter(
                    (item) => item.type === "blob" && !isIgnoredPath(item.path)
                );

                // Prioritize config/important files and source code files first
                const prioritizedBlobs = [
                    ...blobs.filter((item) => isImportantFile(item.path)),
                    ...blobs.filter((item) => !isImportantFile(item.path) && isPotentialCodeFile(item.path)),
                    ...blobs.filter((item) => !isImportantFile(item.path) && !isPotentialCodeFile(item.path)),
                ];

                if (prioritizedBlobs.length > MAX_REPO_FILES) {
                    console.warn(
                        `Repository ${owner}/${repo} has ${prioritizedBlobs.length} files; loading first ${MAX_REPO_FILES} into workspace.`
                    );
                }

                const fetchedFiles = await fetchRepositoryFilesContent({
                    accessToken: token,
                    owner,
                    repo,
                    branch,
                    items: prioritizedBlobs,
                    maxFiles: MAX_REPO_FILES,
                    concurrency: FETCH_CONCURRENCY,
                });

                for (const file of fetchedFiles) {
                    await writeWorkspaceFile({
                        workspacePath: targetDir,
                        filePath: file.path,
                        content: file.content,
                    });
                }

                // Also fetch binary image assets so preview can serve them as data URLs
                const fetchedImages = await fetchRepositoryImageAssets({
                    accessToken: token,
                    owner,
                    repo,
                    branch,
                    items: blobs,
                    concurrency: FETCH_CONCURRENCY,
                });

                for (const img of fetchedImages) {
                    const fullPath = resolveWorkspacePath(targetDir, img.path);
                    await fs.mkdir(path.dirname(fullPath), { recursive: true });
                    await fs.writeFile(fullPath, img.buffer);
                }

                console.log(
                    `[PREVIEW-ASSETS] Stage 1 (workspace): fetched ${fetchedImages.length} image asset(s) for ${owner}/${repo}:`,
                    fetchedImages.map((img) => img.path)
                );
            } catch (err) {
                console.error("Failed to fetch repository files from GitHub:", err.message);
                if (err.statusCode === 401 || err.status === 401) {
                    throw err;
                }
            }
        }
    }

    return targetDir;
}

export async function cleanupRepositoryWorkspace(workspacePath) {
    if (!workspacePath) return;
    try {
        await fs.rm(workspacePath, {
            recursive: true,
            force: true,
        });
    } catch {
        // Ignore cleanup failure
    }
}
