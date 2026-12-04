import { createFileRoute } from "@tanstack/react-router";

function allowed(target: URL) {
  if (target.protocol !== "https:") return false;
  const host = target.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return false;
  return true;
}

export const Route = createFileRoute("/api/cover")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const raw = new URL(request.url).searchParams.get("url") ?? "";
        let target: URL;
        try {
          target = new URL(raw);
        } catch {
          return new Response("Bad url", { status: 400 });
        }
        if (!allowed(target)) return new Response("Bad url", { status: 400 });
        try {
          const res = await fetch(target.toString(), {
            headers: { accept: "image/*,*/*", "user-agent": "Mozilla/5.0" },
            redirect: "follow",
          });
          if (!res.ok) return new Response("Not found", { status: 404 });
          const type = res.headers.get("content-type") ?? "";
          if (!type.startsWith("image/")) return new Response("Not an image", { status: 415 });
          const bytes = await res.arrayBuffer();
          if (bytes.byteLength < 32 || bytes.byteLength > 8_000_000) return new Response("Bad image", { status: 415 });
          return new Response(bytes, {
            headers: {
              "content-type": type,
              "cache-control": "public, max-age=86400",
            },
          });
        } catch {
          return new Response("Not found", { status: 404 });
        }
      },
    },
  },
});
