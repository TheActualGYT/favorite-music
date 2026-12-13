import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/bpm")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const title = url.searchParams.get("title")?.trim() ?? "";
        const artist = url.searchParams.get("artist")?.trim() ?? "";
        if (!title || !artist) return Response.json({ error: "missing title" }, { status: 400 });
        const { fetchBpm } = await import("../../lib/bpm.server");
        const bpm = await fetchBpm(title, artist);
        return Response.json({ bpm });
      },
    },
  },
});
