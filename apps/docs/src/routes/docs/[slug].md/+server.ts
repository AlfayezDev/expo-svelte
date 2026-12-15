export const prerender = true;

import { getMarkdown, pageList } from "#lib/docs.server";
import { error } from "@sveltejs/kit";

export function entries() {
	return pageList().map(({ slug }) => ({ slug }));
}

export function GET({ params }) {
	const markdown = getMarkdown(params.slug);
	if (markdown === undefined) error(404, "Not found");
	return new Response(markdown, { headers: { "content-type": "text/markdown; charset=utf-8" } });
}
