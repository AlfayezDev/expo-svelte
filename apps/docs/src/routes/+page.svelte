<script lang="ts">
	import ArrowRight from "@lucide/svelte/icons/arrow-right";

	import { resolve } from "$app/paths";
	import { autoplayVideo } from "#lib/autoplay";
	import type { NavGroup, NavPage, Platform } from "#lib/docs.server";
	import { enhance } from "#lib/enhance";
	import { REPOSITORY } from "#lib/site";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";

	let { data } = $props();

	let selectedDemoId = $state("animation");
	const activeDemo = $derived(data.demos.find((demo) => demo.id === selectedDemoId) ?? data.demos[0]);

	const sections = $derived(data.areas.flatMap((area) => area.sections));
	const leadSection = $derived(sections[0]);
	const restSections = $derived(sections.slice(1));
	const leadPages = $derived<NavPage[]>(leadSection ? leadSection.items.flatMap((item) => ("pages" in item ? item.pages : [item])) : []);

	const componentGroups = $derived<NavGroup[]>(
		(data.areas.find((area) => area.id === "components")?.sections ?? []).flatMap((section) =>
			section.items.filter((item): item is NavGroup => "pages" in item),
		),
	);

	const LABELS: Record<Platform, string> = { android: "Android", ios: "iOS" };
	const TITLE = "Expo Svelte documentation";
	const DESCRIPTION = "Write Android and iOS apps as Svelte 5 components that become real native views: a guide to the library, its components and its tools.";
</script>

<svelte:head>
	<title>{TITLE}</title>
	<meta name="description" content={DESCRIPTION} />
	{#if data.canonical}<link rel="canonical" href={data.canonical} />{/if}
	<link rel="alternate" type="text/plain" href={resolve("/llms.txt")} title="llms.txt" />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="Expo Svelte" />
	<meta property="og:title" content={TITLE} />
	<meta property="og:description" content={DESCRIPTION} />
	{#if data.canonical}<meta property="og:url" content={data.canonical} />{/if}
	<meta name="twitter:card" content="summary" />
</svelte:head>

<main id="main" class="home">
	<section class="hero">
		<div class="hero-copy">
			<h1>Svelte 5, compiled to native iOS and Android views.</h1>
			<p class="lead">
				Write <code>+mobile.svelte</code> beside <code>+page.svelte</code> in one SvelteKit project. Real Fabric views on Hermes, with no web view and no React unless you import <code>expo-svelte/react</code>.
			</p>
			<div class="cta">
				<a class="button primary" href={resolve("/docs/[slug]", { slug: "creating-a-project" })}>Create a project<ArrowRight size={15} /></a>
				<a class="text-link" href={resolve("/docs/[slug]", { slug: "introduction" })}>Read the introduction</a>
			</div>
		</div>

		<div class="bench">
			<div class="bench-bar">
				<div class="demo-tabs" role="tablist" aria-label="Native examples">
					{#each data.demos as demo (demo.id)}
						<button type="button" role="tab" aria-selected={demo.id === activeDemo.id} onclick={() => (selectedDemoId = demo.id)}>{demo.label}</button>
					{/each}
				</div>
				{#if activeDemo.sources.length > 1}
					<div class="platform-tabs" role="group" aria-label="Recording platform">
						{#each activeDemo.sources as source (source.platform)}
							<button type="button" data-platform={source.platform} aria-pressed={source.platform === media.platform} onclick={() => setVideoPlatform(source.platform)}>{LABELS[source.platform]}</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="bench-body">
				<div class="bench-code" use:enhance={activeDemo.id}>
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- rendered at build time from a snippet of this site -->
					{@html activeDemo.html}
				</div>

				<div class="bench-device">
					{#key activeDemo.id}
						{#each activeDemo.sources as source (source.platform)}
							<div class="phone-frame" data-platform={source.platform}>
								<video
									use:autoplayVideo
									src={source.src}
									poster={source.poster}
									aria-label="{activeDemo.label} running on {LABELS[source.platform]}"
									muted
									loop
									playsinline
									preload="none"
								></video>
							</div>
						{/each}
					{/key}
					<a class="bench-doc-link" href={resolve("/docs/[slug]", { slug: activeDemo.slug })}>{activeDemo.label} guide</a>
				</div>
			</div>
		</div>
	</section>

	<section class="targets" aria-label="Project layout">
		<div class="target">
			<code>src/routes/+page.svelte</code>
			<p>Browser DOM via SvelteKit, unchanged.</p>
		</div>
		<div class="target">
			<code>src/routes/+mobile.svelte</code>
			<p>Native UIKit and Android views via Fabric.</p>
		</div>
		<div class="target">
			<code>src/lib/*</code>
			<p>Shared runes, stores, and remote functions.</p>
		</div>
	</section>

	<section class="directory">
		<h2>Guide</h2>
		{#if leadSection}
			<div class="lead-section">
				<span class="index-num">01</span>
				<div class="lead-section-body">
					<a class="section-name" href={resolve("/docs/[slug]", { slug: leadSection.first.slug })}>{leadSection.title}</a>
					<p class="section-desc">{leadSection.description}</p>
					<ul class="lead-links">
						{#each leadPages as entry (entry.slug)}
							<li><a href={resolve("/docs/[slug]", { slug: entry.slug })}>{entry.title}</a></li>
						{/each}
					</ul>
				</div>
			</div>
		{/if}

		<ol class="section-list" start="2">
			{#each restSections as section, index (section.id)}
				<li>
					<a class="section-entry" href={resolve("/docs/[slug]", { slug: section.first.slug })}>
						<span class="index-num">{String(index + 2).padStart(2, "0")}</span>
						<span class="section-name">{section.title}</span>
						<span class="section-desc">{section.description}</span>
					</a>
				</li>
			{/each}
		</ol>
	</section>

	<section class="components-section">
		<h2>Components</h2>
		<div class="component-groups">
			{#each componentGroups as group (group.title)}
				<div class="component-group">
					<h3>{group.title}</h3>
					<ul>
						{#each group.pages as component (component.slug)}
							<li><a href={resolve("/docs/[slug]", { slug: component.slug })}>{component.title}</a></li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
	</section>

	<footer class="home-footer">
		<span class="footer-brand">Expo Svelte · Svelte 5 on React Native Fabric</span>
		<div class="footer-links">
			<a href={REPOSITORY} rel="noreferrer">GitHub</a>
			<a href="{REPOSITORY}/releases" rel="noreferrer">Releases</a>
			<a href={resolve("/llms.txt")}>llms.txt</a>
		</div>
	</footer>
</main>

<style>
	.home {
		max-width: 1160px;
		margin: 0 auto;
		padding: 0 16px 56px;
	}

	.hero {
		display: grid;
		gap: 36px;
		padding: 44px 0 40px;
	}

	h1 {
		margin: 0;
		max-width: 17ch;
		font-family: var(--docs-display);
		font-size: clamp(2.15rem, 5.4vw, 3.25rem);
		line-height: 1.07;
		font-weight: 500;
		letter-spacing: -0.025em;
		text-wrap: balance;
	}

	.lead {
		max-width: 52ch;
		margin: 18px 0 0;
		font-size: 16.5px;
		line-height: 1.6;
		color: var(--docs-text-secondary);
	}

	.lead code {
		padding: 0.1em 0.35em;
		font: 400 0.85em/1.4 var(--docs-mono);
		color: var(--docs-text-default);
		background: var(--docs-bg-subtle);
		border: 1px solid var(--docs-border-secondary);
		border-radius: var(--docs-radius-xs);
	}

	.cta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px 22px;
		margin-top: 26px;
	}

	.button.primary {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		height: 40px;
		padding: 0 18px;
		font-size: 14.5px;
		font-weight: 500;
		color: #fff;
		text-decoration: none;
		background: var(--accent-button);
		border-radius: var(--docs-radius-sm);
		transition: background-color var(--docs-ease);
	}

	.button.primary:hover {
		background: color-mix(in oklab, var(--accent-button) 88%, #000);
	}

	.text-link {
		font-size: 14.5px;
		font-weight: 500;
		color: var(--docs-text-secondary);
		text-decoration: underline;
		text-decoration-color: var(--docs-border);
		text-decoration-thickness: 0.09em;
		text-underline-offset: 0.22em;
		text-decoration-skip-ink: auto;
		transition:
			color var(--docs-ease),
			text-decoration-color var(--docs-ease);
	}

	.text-link:hover {
		color: var(--docs-text-default);
		text-decoration-color: currentcolor;
	}

	.bench {
		min-width: 0;
		background: var(--docs-bg-subtle);
		border: 1px solid var(--docs-border);
		border-radius: var(--docs-radius-md);
		overflow: hidden;
	}

	.bench-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 12px;
		background: var(--docs-bg-default);
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.demo-tabs,
	.platform-tabs {
		display: flex;
		gap: 2px;
	}

	.demo-tabs button,
	.platform-tabs button {
		height: 36px;
		padding: 0 10px;
		margin-bottom: -1px;
		font-family: var(--docs-mono);
		font-size: 12px;
		font-weight: 500;
		color: var(--docs-text-tertiary);
		background: none;
		border: 0;
		border-bottom: 2px solid transparent;
		cursor: pointer;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	.demo-tabs button:hover,
	.platform-tabs button:hover {
		color: var(--docs-text-default);
	}

	.demo-tabs button[aria-selected="true"],
	:global(:root:not([data-video])) .platform-tabs button[data-platform="ios"],
	:global(:root[data-video="ios"]) .platform-tabs button[data-platform="ios"],
	:global(:root[data-video="android"]) .platform-tabs button[data-platform="android"] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	.bench-body {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	.bench-code {
		min-width: 0;
	}

	.bench-code :global(.code) {
		margin: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
	}

	.bench-code :global(.code pre) {
		padding: 14px 16px;
		font-size: 12.5px;
		line-height: 1.6;
	}

	.bench-device {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 16px;
		border-top: 1px solid var(--docs-border-secondary);
		background: var(--docs-bg-default);
	}

	.phone-frame {
		display: none;
		width: 156px;
		aspect-ratio: 9 / 19.5;
		overflow: hidden;
		background: #000;
		border: 1px solid var(--docs-border);
		border-radius: 18px;
		box-shadow: var(--docs-shadow-sm);
	}

	:global(:root:not([data-video])) .phone-frame[data-platform="ios"],
	:global(:root[data-video="ios"]) .phone-frame[data-platform="ios"],
	:global(:root[data-video="android"]) .phone-frame[data-platform="android"] {
		display: block;
	}

	.phone-frame video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.bench-doc-link {
		font-family: var(--docs-mono);
		font-size: 11.5px;
		color: var(--docs-link);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--docs-link) 40%, transparent);
		text-underline-offset: 0.2em;
	}

	.bench-doc-link:hover {
		text-decoration-color: currentcolor;
	}

	.targets {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 16px;
		padding: 20px 0;
		border-top: 1px solid var(--docs-border-secondary);
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.target code {
		display: inline-block;
		font: 500 13px/1.4 var(--docs-mono);
		color: var(--docs-text-default);
	}

	.target p {
		margin: 4px 0 0;
		font-size: 14px;
		line-height: 1.5;
		color: var(--docs-text-secondary);
	}

	.directory,
	.components-section {
		padding-top: 52px;
	}

	h2 {
		margin: 0 0 20px;
		font-family: var(--docs-display);
		font-size: clamp(1.6rem, 3vw, 2rem);
		line-height: 1.18;
		font-weight: 500;
		letter-spacing: -0.02em;
		text-wrap: balance;
	}

	.index-num {
		font-family: var(--docs-mono);
		font-size: 12px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		color: var(--accent);
	}

	.lead-section {
		display: grid;
		grid-template-columns: 32px minmax(0, 1fr);
		gap: 12px;
		align-items: baseline;
		padding: 20px 0;
		border-top: 1px solid var(--docs-border);
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.section-name {
		display: inline-block;
		font-size: 16.5px;
		font-weight: 600;
		color: var(--docs-text-default);
		text-decoration: none;
	}

	.lead-section .section-name:hover {
		color: var(--docs-link);
	}

	.section-desc {
		display: block;
		margin: 6px 0 0;
		font-size: 14.5px;
		line-height: 1.5;
		color: var(--docs-text-secondary);
	}

	.lead-links {
		display: flex;
		flex-wrap: wrap;
		gap: 8px 20px;
		margin: 14px 0 0;
		padding: 0;
		list-style: none;
	}

	.lead-links a {
		font-size: 14px;
		font-weight: 500;
		color: var(--docs-link);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--docs-link) 40%, transparent);
		text-decoration-thickness: 0.09em;
		text-underline-offset: 0.2em;
		text-decoration-skip-ink: auto;
	}

	.lead-links a:hover {
		text-decoration-color: currentcolor;
	}

	.section-list {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.section-entry {
		display: flex;
		flex-direction: column;
		height: 100%;
		padding: 20px 0;
		text-decoration: none;
		border-bottom: 1px solid var(--docs-border-secondary);
		transition: background-color var(--docs-ease);
	}

	.section-entry .section-name {
		margin-top: 6px;
	}

	.section-entry:hover .section-name {
		color: var(--docs-link);
	}

	.component-groups {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 28px;
		padding-top: 20px;
		border-top: 1px solid var(--docs-border);
	}

	.component-group h3 {
		margin: 0 0 10px;
		font-family: var(--docs-mono);
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--docs-text-tertiary);
	}

	.component-group ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.component-group li + li {
		border-top: 1px solid var(--docs-border-secondary);
	}

	.component-group a {
		display: block;
		padding: 7px 0;
		font-family: var(--docs-mono);
		font-size: 13.5px;
		color: var(--docs-text-default);
		text-decoration: none;
		transition: color var(--docs-ease);
	}

	.component-group a:hover {
		color: var(--docs-link);
	}

	.home-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 24px;
		margin-top: 64px;
		padding-top: 20px;
		font-size: 13px;
		color: var(--docs-text-tertiary);
		border-top: 1px solid var(--docs-border-secondary);
	}

	.footer-links {
		display: flex;
		gap: 20px;
	}

	.footer-links a {
		color: var(--docs-text-secondary);
		text-decoration: none;
	}

	.footer-links a:hover {
		color: var(--docs-text-default);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}

	@media (min-width: 788px) {
		.home {
			padding: 0 32px 72px;
		}
		.hero {
			padding: 56px 0 48px;
		}
		.bench-body {
			grid-template-columns: minmax(0, 1fr) 188px;
		}
		.bench-device {
			border-top: 0;
			border-inline-start: 1px solid var(--docs-border-secondary);
		}
		.targets {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 24px;
		}
		.section-list {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			column-gap: 32px;
		}
		.component-groups {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 32px;
		}
	}

	@media (min-width: 1080px) {
		.hero {
			grid-template-columns: minmax(0, 4.4fr) minmax(0, 7.6fr);
			align-items: center;
			gap: 40px;
		}
		.section-list {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			column-gap: 32px;
		}
		.component-groups {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 28px;
		}
	}
</style>
