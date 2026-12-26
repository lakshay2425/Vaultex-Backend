/**
 * @returns {"acquired" | "same_key" | "busy"}
 */
export function tryAcquireUserLock(userId, balanceCache, idempotencyKey = null) {
    const entry = balanceCache[userId];

    if (entry?.status === "processing") {
        if (
            idempotencyKey &&
            entry.processingIdempotencyKey &&
            entry.processingIdempotencyKey === idempotencyKey
        ) {
            return "same_key";
        }
        return "busy";
    }

    if (entry) {
        entry.status = "processing";
        entry.processingIdempotencyKey = idempotencyKey;
        entry.lastUpdatedAt = Date.now();
    } else {
        balanceCache[userId] = {
            status: "processing",
            processingIdempotencyKey: idempotencyKey,
            lastUpdatedAt: Date.now(),
        };
    }

    return "acquired";
}

export function releaseUserLock(userId, balanceCache) {
    if (balanceCache[userId]) {
        balanceCache[userId].status = "idle";
        balanceCache[userId].processingIdempotencyKey = null;
    }
}

