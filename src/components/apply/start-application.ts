import { rememberLinkEmailed } from "./browser-store";

/** Begins a form and opens its private page. Returns what to tell the parent when it fails. */
export async function startApplication(body: object): Promise<string | null> {
  try {
    const res = await fetch("/api/public/apply/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as {
      path?: string;
      linkWillBeEmailed?: boolean;
      error?: string;
    };
    if (!res.ok || !data.path) return data.error ?? "We could not open the form. Please try again.";
    if (data.linkWillBeEmailed) rememberLinkEmailed(data.path);
    window.location.assign(data.path);
    return null;
  } catch {
    return "We could not reach the school. Check your internet connection and try again.";
  }
}
