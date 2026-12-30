// Closed set of deployment targets, independent of the model barrel and any
// operator input. Human approvals are never Worker profiles.
export const verifierProfiles = Object.freeze(
	[
		"COMMAND",
		"REMOTE",
		"CALENDAR",
		"PILOT",
		"ARTIFACT",
		"NUMERIC_PARITY",
		"WATCH",
		"BUDGET",
		"OBSERVER",
	].map((role) => {
		const mode = `verify-${role.toLowerCase().replaceAll("_", "-")}`;
		return Object.freeze({ role, mode, name: `dodash-paper-${mode}` });
	}),
);

export function verifierProfile(role) {
	const profile = verifierProfiles.find((entry) => entry.role === role);
	if (!profile) throw Error("INVALID_PROFILE");
	return profile;
}
