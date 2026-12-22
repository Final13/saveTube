import type { Metadata } from "next";
import LegalAgreementContent from "@/components/legal-agreement-content";

export const metadata: Metadata = {
  title: "Пользовательское соглашение",
  description:
    "Пользовательское соглашение сайта Save-Tube.ru. Мы описали основные положения работы с сайтом. Если у вас будут вопросы, пишите в поддержку!",
  alternates: { canonical: "/agreement" },
};

export default function AgreementPage() {
  return <LegalAgreementContent />;
}
