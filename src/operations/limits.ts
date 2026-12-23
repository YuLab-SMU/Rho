export const serviceLimits = { maxRequestBytes: 1024 * 1024, maxEventBytes: 65536, eventRetention: 256, maxSubscriptions: 8, maxQueue: 32, maxContexts: 128, maxBindings: 64, maxActivities: 256, maxContextBytes: 1024 * 1024, maxRetainedMetadataBytes: 32 * 1024 * 1024 };
// Removing a project: how long its stopped work may take to end before the removal is refused and
// the project stays listed (stopWaitMs), how many removed projects are remembered to be listed
// again as they were, the oldest forgotten first (kept), and how many of the person's newest
// commands are read to find the running ones (commandsRead).
export const projectRemovalLimits = { stopWaitMs: 15000, kept: 64, commandsRead: 200 };
export const runContextLimits = { errorExcerptBytes: 8192 };
// The methods one layered Agent grant may hold. The Agent pages through them (20 a page, at
// most 64 KiB), so this bounds the grant rather than the Agent's context. A default business
// grant that would exceed it is refused, never silently cut.
export const layeredGrantLimits = { maxMethods: 128 };
