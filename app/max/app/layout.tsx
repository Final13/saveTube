import type { Metadata } from "next";
import Script from "next/script";

export const metadata: Metadata = {
  title: "SaveTube в MAX",
  robots: { index: false, follow: false },
};

const MAX_APP_STYLES = `
  html:has(.max-app-app),
  body:has(.max-app-app) {
    background: var(--color-zinc-950);
    color-scheme: dark;
  }
  body:has(.max-app-app) header,
  body:has(.max-app-app) footer {
    display: none;
  }
  body:has(.max-app-app) main {
    max-width: 56rem;
    padding-top: 0;
    padding-bottom: 0;
  }
  .max-app-app {
    width: 100%;
    margin: 0;
    padding-bottom: 0.5rem;
    background: var(--color-zinc-950);
    color: var(--color-zinc-100);
  }
  .max-app-topbar {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.25rem 0;
    border-bottom: 1px solid var(--color-zinc-800);
    background: var(--color-zinc-950);
  }
  .max-app-brand {
    color: var(--color-sky-400);
    font-size: 1.125rem;
    line-height: 1.75rem;
    font-weight: 700;
  }
  .max-app-account {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2rem;
    padding: 0.25rem 0.75rem;
    border-radius: 0.625rem;
    background: var(--color-sky-600);
    color: var(--color-white);
    font-size: 1rem;
    line-height: 1.5rem;
    font-weight: 600;
    text-decoration: none;
  }
  .max-app-account:hover,
  .max-app-account-active {
    background: var(--color-sky-500);
  }
  .max-app-legal {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.25rem 1rem;
    padding: 0.875rem 0 0.25rem;
    border-top: 1px solid var(--color-zinc-800);
    color: var(--color-zinc-400);
    font-size: 1rem;
    line-height: 1.5rem;
    text-align: center;
  }
  .max-app-legal a:hover {
    color: var(--color-sky-400);
    text-decoration: underline;
  }
  .max-app-document .prose-savetube {
    padding-top: 1rem;
    padding-bottom: 1rem;
  }
  .max-app-document .prose-savetube h1 {
    margin-bottom: 1rem;
    font-size: 1.5rem;
  }
  .max-app-document .prose-savetube h2 {
    margin-top: 1.5rem;
  }
`;

export default function MaxAppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <Script src="https://st.max.ru/js/max-web-app.js" strategy="afterInteractive" />
      <style>{MAX_APP_STYLES}</style>
      <div className="dark max-app-app">{children}</div>
    </>
  );
}
