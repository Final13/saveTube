import type { Metadata } from "next";
import Script from "next/script";

export const metadata: Metadata = {
  title: "SaveTube в MAX",
  robots: { index: false, follow: false },
};

const MAX_LEGAL_STYLES = `
  body:has(.max-app-app) header,
  body:has(.max-app-app) footer {
    display: none;
  }
  body:has(.max-app-app) main {
    max-width: 56rem;
  }
  .max-app-app {
    width: 100%;
    margin: 0 auto;
    padding-bottom: 2rem;
  }
  .max-app-topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.875rem 0;
    border-bottom: 1px solid var(--color-zinc-200);
    background: var(--color-white);
    color: var(--color-zinc-500);
    font-size: 0.875rem;
  }
  .max-app-brand {
    color: var(--color-sky-600);
    font-weight: 700;
  }
  .max-app-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 1rem;
  }
  .max-app-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.75rem;
    padding: 0.5rem 0.875rem;
    border: 1px solid var(--color-zinc-300);
    border-radius: 0.75rem;
    color: var(--color-zinc-700);
    font-size: 0.875rem;
    font-weight: 600;
    text-decoration: none;
  }
  .max-app-tab:hover {
    background: var(--color-zinc-100);
  }
  .max-app-tab-active {
    border-color: var(--color-sky-600);
    background: var(--color-sky-600);
    color: var(--color-white);
  }
  .max-app-tab-active:hover {
    background: var(--color-sky-700);
  }
  html.dark .max-app-topbar {
    border-color: var(--color-zinc-800);
    background: var(--color-zinc-950);
    color: var(--color-zinc-400);
  }
  html.dark .max-app-tab {
    border-color: var(--color-zinc-700);
    color: var(--color-zinc-300);
  }
  html.dark .max-app-tab:hover {
    background: var(--color-zinc-800);
  }
  html.dark .max-app-tab-active {
    border-color: var(--color-sky-500);
    background: var(--color-sky-500);
    color: var(--color-white);
  }
`;

export default function MaxLegalLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <Script src="https://st.max.ru/js/max-web-app.js" strategy="afterInteractive" />
      <style>{MAX_LEGAL_STYLES}</style>
      <div className="max-app-app">{children}</div>
    </>
  );
}
