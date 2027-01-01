/** Public address used in printed codes and shared links. */
export function getPublicBaseUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

/** Codes made anywhere but production point at an address that will not be the school's final one. */
export function isFinalPublicAddress(): boolean {
  return (process.env.APP_ENV ?? "").trim().toLowerCase() === "production";
}

/**
 * Redirects a short link to the enquiry form. The Location is relative because, behind
 * the proxy, the request URL holds the container's address rather than the public one.
 */
export function redirectToEnquire(param: "qr" | "ref", code: string): Response {
  const query = new URLSearchParams({ [param]: code.slice(0, 80) });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `/enquire?${query.toString()}`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
