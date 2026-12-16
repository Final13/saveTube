import { runMaxBotWorker } from "@/lib/max/worker";

runMaxBotWorker().catch((error) => {
  console.error("MAX bot worker stopped:", error);
  process.exit(1);
});
