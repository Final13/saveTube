import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import { hasActiveSubscription } from "@/lib/payments-store";
import { getPaymentProvider } from "@/lib/settings-store";
import MaxAppHome from "@/components/max-app-home";

function documentId(value: string | string[] | undefined): "agreement" | "privacy" | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return single === "privacy" || single === "agreement" ? single : undefined;
}

export default async function MaxAppPage({
  searchParams,
}: {
  searchParams: Promise<{
    doc?: string | string[];
    WebAppStartParam?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const current = documentId(params.doc) ?? documentId(params.WebAppStartParam);
  const session = await getSession();
  const user = session.userId && !session.auto ? await findUserById(session.userId) : null;
  const verified = Boolean(user && session.email && user.email === session.email.toLowerCase());
  const [active, provider] = await Promise.all([
    verified && user ? hasActiveSubscription(user.email) : Promise.resolve(false),
    getPaymentProvider(),
  ]);

  return (
    <MaxAppHome
      sessionEmail={verified && user ? user.email : null}
      active={active}
      provider={provider}
      documentId={current}
    />
  );
}
