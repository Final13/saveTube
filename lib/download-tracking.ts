export function trackSiteDownload(): void {
  try {
    const eventId = window.crypto.randomUUID();
    void fetch("/api/download-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}
