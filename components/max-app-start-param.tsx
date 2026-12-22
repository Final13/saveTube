"use client";

import { useEffect } from "react";

const DOCUMENTS = new Set(["agreement", "privacy"]);

export default function MaxLegalStartParam({ documentId }: { documentId: string }) {
  useEffect(() => {
    let attempts = 0;
    const applyStartParam = () => {
      const webApp = (
        window as unknown as {
          WebApp?: { initDataUnsafe?: { start_param?: string } };
        }
      ).WebApp;
      const startParam = webApp?.initDataUnsafe?.start_param;
      if (!startParam || !DOCUMENTS.has(startParam)) return false;
      if (startParam !== documentId) {
        window.location.replace(`/max/app?doc=${startParam}`);
      }
      return true;
    };

    if (applyStartParam()) return;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (applyStartParam() || attempts >= 100) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [documentId]);

  return null;
}
