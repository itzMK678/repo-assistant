const PREVIEW_ASSET_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_STORED_SESSIONS = 25;

// Map<sessionId, { userId: string | null, assets: Array, expiresAt: number }>
const assetStore = new Map();

function pruneExpired() {
    const now = Date.now();
    for (const [id, entry] of assetStore.entries()) {
        if (entry.expiresAt <= now) {
            assetStore.delete(id);
        }
    }
}

export function storePreviewAssets({ sessionId, userId = null, assets = [] }) {
    if (!sessionId || !Array.isArray(assets) || assets.length === 0) {
        return;
    }

    pruneExpired();

    // Evict oldest entries if at capacity
    while (assetStore.size >= MAX_STORED_SESSIONS) {
        const oldestKey = assetStore.keys().next().value;
        if (!oldestKey) break;
        assetStore.delete(oldestKey);
    }

    assetStore.set(sessionId, {
        userId: userId ?? null,
        assets,
        expiresAt: Date.now() + PREVIEW_ASSET_TTL_MS,
    });
}

export function getPreviewAssets(sessionId, userId = null) {
    if (!sessionId) {
        return null;
    }

    pruneExpired();

    const entry = assetStore.get(sessionId);
    if (!entry) {
        return null;
    }

    // Ensure a user can only read assets from their own session
    if (entry.userId !== null && entry.userId !== userId) {
        return null;
    }

    return entry.assets;
}
