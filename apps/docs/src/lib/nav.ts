import type { NavArea } from "./docs.server";

export function findActiveArea(areas: NavArea[], slug: string | undefined): NavArea | undefined {
	if (!slug) return undefined;
	return areas.find((area) =>
		area.sections.some((section) =>
			section.items.some((entry) => ("pages" in entry ? entry.pages.some((item) => item.slug === slug) : entry.slug === slug)),
		),
	);
}
