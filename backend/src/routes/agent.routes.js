import express from "express";

import {
    runAgentController,
    publishAgentChangesController,
    getPreviewAssetsController,
} from "../controllers/agent.controller.js";

import {
    requireAuth,
} from "../middleware/auth.middleware.js";

const router =
    express.Router();

router.post(
    "/run",
    requireAuth,
    runAgentController
);

router.get(
    "/preview-assets/:sessionId",
    requireAuth,
    getPreviewAssetsController
);

router.post(
    "/publish",
    requireAuth,
    publishAgentChangesController
);

export default router;