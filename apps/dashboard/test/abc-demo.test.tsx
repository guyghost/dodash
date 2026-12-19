import type { DashboardData } from "@dodash/models";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AbcDashboard } from "../src/abc/AbcDashboard.js";
import demo from "../src/abc/demo.json";

afterEach(cleanup);
const click = (name: string) =>
	fireEvent.click(screen.getByRole("button", { name }));
const portfolio = () =>
	screen.getByRole("table", { name: "Portefeuille" }).textContent;
it("sépare inspection historique, sélection et santé", () => {
	render(<AbcDashboard />);
	const start = portfolio();
	expect(start).toContain("-51,98");
	fireEvent.change(screen.getByRole("combobox"), {
		target: { value: "ETH-USD" },
	});
	expect(portfolio()).toBe(start);
	expect(screen.getByText("Quantité signée")).toBeTruthy();
	fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
	expect(portfolio()).toContain("aucune clôture");
	expect(screen.getByText(/se superposent/)).toBeTruthy();
	expect(screen.getByRole("status").textContent).toContain("Synchronisées");
	click("Dernière");
	expect(portfolio()).toBe(start);
});
it("escalade, suspend toute comparaison puis récupère les lots réellement disponibles", () => {
	render(<AbcDashboard />);
	const start = portfolio();
	click("Retard 5 min");
	click("Retard 15 min");
	expect(portfolio()).toBe(start);
	expect(screen.getByText(/Escalade/)).toBeTruthy();
	click("Désynchroniser");
	expect(screen.queryByRole("table")).toBeNull();
	expect(screen.queryByRole("img")).toBeNull();
	click("Rétablir");
	expect(portfolio()).not.toBe(start);
	expect(screen.getByText(/Résolution/)).toBeTruthy();
	click("Simuler l’arrêt");
	expect(screen.getByText(/lecture seule/)).toBeTruthy();
	expect(
		(screen.getByRole("button", { name: "Rétablir" }) as HTMLButtonElement)
			.disabled,
	).toBe(true);
	click("Réinitialiser la démo");
	expect(portfolio()).toBe(start);
});
it("ne propose pas de rétablir une démo arrêtée après divergence", () => {
	render(<AbcDashboard />);
	click("Désynchroniser");
	click("Simuler l’arrêt");
	expect(screen.getByRole("alert").textContent).not.toContain("Rétablir");
	expect(screen.queryByRole("table")).toBeNull();
	click("Réinitialiser la démo");
	expect(portfolio()).toBeTruthy();
});
it("ne publie ni chiffres ni signal vert sans provenance valide", () => {
	render(
		<AbcDashboard
			data={
				{
					...demo,
					manifest: { ...demo.manifest, source: "UNKNOWN" },
				} as DashboardData
			}
		/>,
	);
	expect(screen.getByRole("alert")).toBeTruthy();
	expect(screen.queryByRole("table")).toBeNull();
	expect(screen.queryByRole("status")).toBeNull();
});
