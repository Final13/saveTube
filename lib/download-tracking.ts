export function trackSiteDownload(mediaType: "video" | "audio" = "video"): void {
  try {
    const eventId = window.crypto.randomUUID();
    void fetch("/api/download-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId, mediaType }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}
