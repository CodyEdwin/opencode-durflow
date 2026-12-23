// Long-running loop with per-page durable steps, retries, timeouts and
// checkpoints. Each page is memoized; a crash resumes at the first incomplete
// page and passes the stored checkpoint progress to the retried attempt.
export default {
  name: "example/poll-job",
  description: "Process pages of a JSON API with durable retries, checkpoints and cursor progress",
  inputExample: { url: "https://example.com/api/items", maxPages: 5, delayMs: 500 },
  async handler(ctx, input) {
    const url = typeof input?.url === "string" && input.url ? input.url : "https://example.com/api/items";
    const maxPages = Math.max(1, Math.min(50, Number.isFinite(input?.maxPages) ? Math.trunc(input.maxPages) : 5));
    const delayMs = Math.max(0, Math.min(60_000, Number.isFinite(input?.delayMs) ? Math.trunc(input.delayMs) : 500));

    let cursor = null;
    let processed = 0;
    let pages = 0;

    for (let page = 0; page < maxPages; page += 1) {
      const pageResult = await ctx.step(
        `fetch-page-${page}`,
        async ({ progress, checkpoint, signal, attempt }) => {
          const startCursor = progress?.cursor ?? cursor;
          if (progress?.attempt !== attempt) {
            await checkpoint({ cursor: startCursor, attempt, page });
          }
          const separator = url.includes("?") ? "&" : "?";
          const target = `${url}${separator}page=${page}${startCursor ? `&cursor=${encodeURIComponent(startCursor)}` : ""}`;
          const response = await fetch(target, { signal });
          if (!response.ok) throw new Error(`Request failed with HTTP ${response.status}`);
          return response.json();
        },
        { retries: 3, retryDelayMs: 500, backoffFactor: 2, timeoutMs: 10_000 },
      );

      pages += 1;
      processed += Array.isArray(pageResult?.items) ? pageResult.items.length : 0;
      const nextCursor = pageResult?.nextCursor ?? null;
      ctx.log(`Processed page ${page}`, { processed, nextCursor });
      cursor = nextCursor;
      if (!nextCursor || pageResult?.done === true) break;
      if (page < maxPages - 1 && delayMs > 0) await ctx.sleep(delayMs);
    }

    return { url, processed, pages, lastCursor: cursor };
  },
};
