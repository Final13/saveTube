export type MaxReferrer = "savetube" | "rutster";

export function parseMaxReferrer(value: unknown): MaxReferrer | null {
  if (value === "site_savetube" || value === "savetube") return "savetube";
  if (value === "site_rutster" || value === "rutster") return "rutster";
  return null;
}
