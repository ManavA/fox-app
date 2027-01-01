const RESERVED_PATH = /^\/(?:api|assets|oauth|ws|__t3code)(?:\/|$)/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const mode = request.headers.get("Sec-Fetch-Mode");
    const navigation =
      mode === "navigate" ||
      (mode === null && request.headers.get("Accept")?.includes("text/html"));
    if (navigation && (request.method === "GET" || request.method === "HEAD")) {
      let path;
      try {
        path = decodeURIComponent(url.pathname);
      } catch {
        return notFound();
      }
      if (!path.includes(".") && !RESERVED_PATH.test(path)) {
        // Asset routing adds the same headers to the shell as for a direct request.
        url.pathname = "/";
        url.search = "";
        return env.ASSETS.fetch(new Request(url, request));
      }
    }

    return notFound();
  },
};

function notFound() {
  return new Response(null, {
    status: 404,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
