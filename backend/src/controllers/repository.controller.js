import {
    analyzeRepository,
    listRepositoryFiles,
    readRepositoryFile,
    searchRepository,
    detectProjectType
} from "../services/repository/repository-analyzer.service.js";

import {
    getGithubAccessToken,
    getRepository,
    getRepositoryTree,
    fetchRepositoryImageAssets,
} from "../services/github/github.service.js";

const REPO_IMAGE_MIME_TYPES = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    ico: "image/x-icon",
    avif: "image/avif",
    mp4: "video/mp4",
    webm: "video/webm",
    ogg: "video/ogg",
    mov: "video/quicktime",
};


async function getGitHubToken(req) {
    if (!req.user?.id) {
        const error = new Error(
            "GitHub authentication is required."
        );

        error.statusCode = 401;

        throw error;
    }

    return await getGithubAccessToken(req.user.id);
}


/**
 * GET /api/repositories/:owner/:repo/analyze
 */
export async function analyzeRepositoryController(req, res, next) {
    try {
        const { owner, repo } = req.params;

        const accessToken = await getGitHubToken(req);

        const result = await analyzeRepository({
            accessToken,
            owner,
            repo
        });

        res.json({
            success: true,
            data: result
        });
    } catch (error) {
        next(error);
    }
}


/**
 * GET /api/repositories/:owner/:repo/files
 */
export async function listRepositoryFilesController(
    req,
    res,
    next
) {
    try {
        const { owner, repo } = req.params;

        const accessToken = await getGitHubToken(req);

        const files = await listRepositoryFiles({
            accessToken,
            owner,
            repo
        });

        res.json({
            success: true,
            data: files
        });
    } catch (error) {
        next(error);
    }
}


/**
 * GET /api/repositories/:owner/:repo/file
 */
export async function readRepositoryFileController(
    req,
    res,
    next
) {
    try {
        const { owner, repo } = req.params;
        const { path } = req.query;

        if (!path) {
            const error = new Error(
                "File path is required."
            );

            error.statusCode = 400;

            throw error;
        }

        const accessToken = await getGitHubToken(req);

        const file = await readRepositoryFile({
            accessToken,
            owner,
            repo,
            path
        });

        res.json({
            success: true,
            data: file
        });
    } catch (error) {
        next(error);
    }
}


/**
 * GET /api/repositories/:owner/:repo/search
 */
export async function searchRepositoryController(
    req,
    res,
    next
) {
    try {
        const { owner, repo } = req.params;
        const { q } = req.query;

        if (!q) {
            const error = new Error(
                "Search query is required."
            );

            error.statusCode = 400;

            throw error;
        }

        const accessToken = await getGitHubToken(req);

        const result = await searchRepository({
            accessToken,
            owner,
            repo,
            query: q
        });

        res.json({
            success: true,
            data: result
        });
    } catch (error) {
        next(error);
    }
}


/**
 * GET /api/repositories/:owner/:repo/assets
 * Returns binary image assets as data URLs for live repository previews.
 */
export async function getRepositoryAssetsController(req, res, next) {
    try {
        const { owner, repo } = req.params;
        const accessToken = await getGitHubToken(req);

        const repoInfo = await getRepository({ accessToken, owner, repo });
        const branch = req.query.branch || repoInfo.default_branch;

        const treeData = await getRepositoryTree({
            accessToken,
            owner,
            repo,
            branch,
        });

        const blobs = (treeData?.tree || []).filter((item) => item.type === "blob");
        const fetchedImages = await fetchRepositoryImageAssets({
            accessToken,
            owner,
            repo,
            branch,
            items: blobs,
        });

        const assets = fetchedImages.map((img) => {
            const ext = img.path.includes(".")
                ? img.path.slice(img.path.lastIndexOf(".") + 1).toLowerCase()
                : "";
            const mimeType = REPO_IMAGE_MIME_TYPES[ext] || "application/octet-stream";
            return {
                path: img.path.replaceAll("\\", "/"),
                mimeType,
                dataUrl: `data:${mimeType};base64,${img.buffer.toString("base64")}`,
            };
        });

        const videoCount = assets.filter((a) => a.mimeType.startsWith("video/")).length;
        console.log(
            `[PREVIEW-ASSETS] GET /repositories/${owner}/${repo}/assets -> ${assets.length} media asset(s) (${videoCount} video):`,
            assets.map((a) => `${a.path} (${a.mimeType})`)
        );

        res.json({
            success: true,
            data: assets,
        });
    } catch (error) {
        next(error);
    }
}

/**
 * GET /api/repositories/:owner/:repo/project-type
 */
export async function detectProjectTypeController(
    req,
    res,
    next
) {
    try {
        const { owner, repo } = req.params;

        const accessToken = await getGitHubToken(req);

        const result = await detectProjectType({
            accessToken,
            owner,
            repo
        });

        res.json({
            success: true,
            data: result
        });
    } catch (error) {
        next(error);
    }
}