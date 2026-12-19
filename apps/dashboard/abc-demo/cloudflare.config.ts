import { defineConfig } from "cf/config";

// Dedicated static deployment. Never inherit the dashboard API or an SPA fallback.
export default defineConfig({
	worker: {
		name: "dodash-paper-abc-dashboard",
		compatibilityDate: "2026-08-18",
		workersDev: true,
		previewUrls: false,
		assets: { notFoundHandling: "none" },
	},
});
