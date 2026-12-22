import type { Metadata } from "next";
import LegalPrivacyContent from "@/components/legal-privacy-content";

export const metadata: Metadata = {
  title: "Политика конфиденциальности",
  description:
    "Политика конфиденциальности сайта Save-Tube.ru. Основные положения можете прочитать в данной статье. Пишите в поддержку если будут вопросы.",
  alternates: { canonical: "/privacy-policy" },
};

export default function PrivacyPolicyPage() {
  return <LegalPrivacyContent />;
}
