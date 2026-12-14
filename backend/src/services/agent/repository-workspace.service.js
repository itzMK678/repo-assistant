import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";

import {
    getGithubAccessToken,
    getRepository,
    getRepositoryTree,
    getRepositoryFile,
} from "../github/github.service.js";

import {
    writeWorkspaceFile,
} from "./workspace.service.js";

import {
    isIgnoredPath,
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

    // If initial files were provided, write them
    if (Array.isArray(initialFiles) && initialFiles.length > 0) {
        for (const file of initialFiles) {
            if (file?.path) {
                await writeWorkspaceFile({
                    workspacePath: targetDir,
                    filePath: file.path,
                    content: file.content ?? "",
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
            } catch {
                // Token not found or not authenticated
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

                if (blobs.length > MAX_REPO_FILES) {
                    console.warn(
                        `Repository ${owner}/${repo} has ${blobs.length} files; loading first ${MAX_REPO_FILES} into workspace.`
                    );
                }

                const itemsToFetch = blobs.slice(0, MAX_REPO_FILES);

                for (let i = 0; i < itemsToFetch.length; i += FETCH_CONCURRENCY) {
                    const batch = itemsToFetch.slice(i, i + FETCH_CONCURRENCY);
                    await Promise.all(
                        batch.map(async (item) => {
                            try {
                                const fileData = await getRepositoryFile({
                                    accessToken: token,
                                    owner,
                                    repo,
                                    path: item.path,
                                    branch,
                                });

                                let content = "";
                                if (fileData.encoding === "base64" && fileData.content) {
                                    content = Buffer.from(fileData.content, "base64").toString("utf8");
                                } else if (typeof fileData.content === "string") {
                                    content = fileData.content;
                                }

                                await writeWorkspaceFile({
                                    workspacePath: targetDir,
                                    filePath: item.path,
                                    content,
                                });
                            } catch {
                                // Skip binary or inaccessible files
                            }
                        })
                    );
                }
            } catch (err) {
                console.error("Failed to fetch repository files from GitHub:", err.message);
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
