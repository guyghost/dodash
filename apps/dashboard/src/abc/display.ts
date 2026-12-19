import type { DashboardArm } from "@dodash/models";

export const arms = ["A", "B", "C"] as const;
export const names: Record<DashboardArm, string> = {
	A: "Référence",
	B: "Filtre SHORT",
	C: "Filtre + ATR",
};
export const number = (value: number, digits = 2) =>
	value.toLocaleString("fr-FR", {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
export const money = (value: number) => `${number(value)} $`;
export const gain = (value: number) =>
	`${value >= 0.005 ? "+" : ""}${money(Math.abs(value) < 0.005 ? 0 : value)}`;
export const sign = (value: number) =>
	Math.abs(value) < 0.005 ? "" : value < 0 ? "loss" : "gain";
export const pct = (value: number) => `${number(value * 100)} %`;
export const time = (at: number) => new Date(at).toISOString().slice(11, 16);
export const date = (at: number) =>
	new Intl.DateTimeFormat("fr-FR", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(at);
