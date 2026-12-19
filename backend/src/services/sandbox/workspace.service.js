import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { decodeGitHubFileContent } from "../../utils/repository.utils.js";
import { writeWorkspaceFile } from "../agent/workspace.service.js";

export async function createWorkspace(files = []) {
    const workspaceId = crypto.randomUUID();

    const workspacePath = await fs.mkdtemp(
        path.join(os.tmpdir(), `repoassistant-${workspaceId}-`)
    );

    for (const file of files) {
        if (!file?.path) {
            continue;
        }

        const content =
            file.encoding === "base64"
                ? decodeGitHubFileContent(file) ?? ""
                : file.content ?? "";

        await writeWorkspaceFile({
            workspacePath,
            filePath: file.path,
            content,
        });
    }

    return workspacePath;
}

export async function removeWorkspace(workspacePath) {
    if (!workspacePath) {
        return;
    }

    try {
        await fs.rm(workspacePath, {
            recursive: true,
            force: true,
        });
    } catch (error) {
        console.error(
            "Failed to remove sandbox workspace:",
            error
        );
    }
}
