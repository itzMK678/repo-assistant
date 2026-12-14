import express from "express";

import {
    dockerHealth,
    runSandbox,
} from "../controllers/sandbox.controller.js";

import {
    requireAuth,
} from "../middleware/auth.middleware.js";

const router = express.Router();

router.get(
    "/health",
    dockerHealth
);

router.post(
    "/run",
    requireAuth,
    runSandbox
);

export default router;