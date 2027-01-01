import { useCallback, useEffect, useRef, useState } from "react";

const SAVE_AFTER_MS = 900;
const RETRY_AFTER_MS = 8000;

/**
 * Saves answers as they are typed. Only what changed is sent, one request at a time, and
 * anything that fails to save is kept and tried again.
 */
export function useAnswerSaving(endpoint: string) {
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [saveError, setSaveError] = useState("");
  const waiting = useRef<Record<string, string>>({});
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Sends what is waiting. Resolves to false if something could not be saved. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    if (running.current) await running.current;
    const batch = waiting.current;
    if (Object.keys(batch).length === 0) return true;
    waiting.current = {};
    setSaveState("saving");

    const attempt = (async () => {
      let message = "Not saved yet. Check your internet connection. We will keep trying.";
      let canRetry = true;
      try {
        const res = await fetch(endpoint, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers: batch }),
        });
        if (res.ok) {
          setSaveState("saved");
          return true;
        }
        if (res.status < 500 && res.status !== 429) {
          canRetry = false;
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          message = data.error ?? "Your answers could not be saved.";
        }
      } catch {
        // No connection: keep the answers and try again
      }
      waiting.current = { ...batch, ...waiting.current };
      setSaveError(message);
      setSaveState("failed");
      if (canRetry) timer.current = setTimeout(() => void flush(), RETRY_AFTER_MS);
      return false;
    })();
    running.current = attempt;
    const saved = await attempt;
    if (running.current === attempt) running.current = null;
    return saved;
  }, [endpoint]);

  const change = useCallback(
    (key: string, value: string) => {
      waiting.current[key] = value;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
    },
    [flush]
  );

  // Closing the tab or switching app must not lose the last few letters
  useEffect(() => {
    const saveNow = () => {
      if (document.visibilityState !== "hidden") return;
      const batch = waiting.current;
      if (Object.keys(batch).length === 0) return;
      void fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: batch }),
        keepalive: true,
      }).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", saveNow);
    return () => document.removeEventListener("visibilitychange", saveNow);
  }, [endpoint]);

  return { change, flush, saveState, saveError };
}
