"use client";

import { useEffect, useRef } from "react";

type DocumentId = "agreement" | "privacy";
const START_PARAMS = new Set(["account", "agreement", "privacy"]);

export default function MaxAppStartParam({ documentId }: { documentId?: DocumentId }) {
  const initialDocumentId = useRef(documentId);

  useEffect(() => {
    let attempts = 0;
    const applyStartParam = () => {
      const webApp = (
        window as unknown as {
          WebApp?: { initDataUnsafe?: { start_param?: string } };
        }
      ).WebApp;
      const startParam = webApp?.initDataUnsafe?.start_param;
      if (!startParam || !START_PARAMS.has(startParam)) return false;
      const targetDocument = DOCUMENTS.has(startParam) ? (startParam as DocumentId) : undefined;
      if (targetDocument !== initialDocumentId.current) {
        window.location.replace(
          targetDocument ? `/max/app?doc=${targetDocument}` : "/max/app",
        );
      }
      return true;
    };

    if (applyStartParam()) return;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (applyStartParam() || attempts >= 100) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  return null;
}

const DOCUMENTS = new Set(["agreement", "privacy"]);
