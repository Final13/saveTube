import { redirect } from "next/navigation";

export default async function LegacyMaxLegalPage({
  searchParams,
}: {
  searchParams: Promise<{ doc?: string | string[] }>;
}) {
  const params = await searchParams;
  const doc = (Array.isArray(params.doc) ? params.doc[0] : params.doc) === "privacy" ? "privacy" : "agreement";
  redirect(`/max/app?doc=${doc}`);
}
