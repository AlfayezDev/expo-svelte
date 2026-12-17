<script lang="ts">
	import { resolve } from "$app/paths";
	import { autoplayVideo } from "#lib/autoplay";
	import type { NavGroup, NavPage } from "#lib/docs.server";
	import { enhance } from "#lib/enhance";
	import { PLATFORM_LABELS, REPOSITORY } from "#lib/site";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";

	let { data } = $props();

	let selectedDemoId = $state("animation");
	const activeDemo = $derived(data.demos.find((demo) => demo.id === selectedDemoId) ?? data.demos[0]);

	const sections = $derived(data.areas.filter((area) => area.id !== "components").flatMap((area) => area.sections));
	const leadSection = $derived(sections[0]);
	const restSections = $derived(sections.slice(1));
	const leadPages = $derived<NavPage[]>(leadSection ? leadSection.items.flatMap((item) => ("pages" in item ? item.pages : [item])) : []);

	const componentGroups = $derived<NavGroup[]>(
		(data.areas.find((area) => area.id === "components")?.sections ?? []).flatMap((section) =>
			section.items.filter((item): item is NavGroup => "pages" in item),
		),
	);

	const TITLE = "Expo Svelte documentation";
	const DESCRIPTION = "Guide and component reference for Expo Svelte, which compiles Svelte 5 components to native Android and iOS views.";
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
				Write <code>+mobile.svelte</code> beside <code>+page.svelte</code> in one SvelteKit project. Real Fabric views on Hermes, with no WebView, and React only when you import <code>expo-svelte/react</code>.
			</p>
			<div class="cta">
				<a class="button primary" href={resolve("/docs/[slug]", { slug: "creating-a-project" })}>Create a project</a>
				<a class="text-link" href={resolve("/docs/[slug]", { slug: "introduction" })}>Read the introduction</a>
			</div>
		</div>

		<div class="bench">
			<div class="bench-bar">
				<div class="demo-tabs" role="group" aria-label="Native examples">
					{#each data.demos as demo (demo.id)}
						<button type="button" aria-pressed={demo.id === activeDemo.id} onclick={() => (selectedDemoId = demo.id)}>{demo.label}</button>
					{/each}
				</div>
				{#if activeDemo.sources.length > 1}
					<div class="platform-tabs" role="group" aria-label="Recording platform">
						{#each activeDemo.sources as source (source.platform)}
							<button type="button" data-platform={source.platform} aria-pressed={source.platform === media.platform} onclick={() => setVideoPlatform(source.platform)}>
								{PLATFORM_LABELS[source.platform]}
							</button>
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
									width={source.platform === "ios" ? 634 : 618}
									height={1280}
									aria-label="{activeDemo.label} running on {PLATFORM_LABELS[source.platform]}"
									controls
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
		max-width: 1240px;
		margin: 0 auto;
		padding: 0 16px max(64px, env(safe-area-inset-bottom));
	}

	.hero {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 36px;
		padding: 40px 0 44px;
	}

	.hero-copy {
		min-width: 0;
	}

	h1 {
		margin: 0;
		max-width: 16ch;
		font-family: var(--docs-display);
		font-size: clamp(2.2rem, 5vw, 3.25rem);
		line-height: 1.06;
		font-weight: 500;
		letter-spacing: -0.026em;
		text-wrap: balance;
	}

	.lead {
		max-width: 48ch;
		margin: 18px 0 0;
		font-size: 16.5px;
		line-height: 1.6;
		color: var(--docs-text-secondary);
	}

	.lead code {
		padding: 0.1em 0.36em;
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
		gap: 14px 22px;
		margin-top: 26px;
	}

	.button.primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		padding: 0 18px;
		font-size: 14.5px;
		font-weight: 500;
		color: var(--accent-button-fg);
		text-decoration: none;
		background: var(--accent-button);
		border-radius: var(--docs-radius-md);
		transition:
			background-color var(--docs-ease),
			transform var(--docs-ease);
	}

	@media (hover: hover) {
		.button.primary:hover {
			background: var(--accent-button-hover);
		}
	}

	.button.primary:active {
		transform: scale(0.97);
	}

	@media (prefers-reduced-motion: reduce) {
		.button.primary {
			transition: background-color var(--docs-ease);
		}
		.button.primary:active {
			transform: none;
		}
	}

	.text-link {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		font-size: 14.5px;
		font-weight: 500;
		color: var(--docs-text-secondary);
		text-decoration: underline;
		text-decoration-color: var(--docs-border);
		text-underline-offset: 0.25em;
		transition:
			color var(--docs-ease),
			text-decoration-color var(--docs-ease);
	}

	@media (hover: hover) {
		.text-link:hover {
			color: var(--docs-text-default);
			text-decoration-color: currentcolor;
		}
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
		align-items: stretch;
		justify-content: space-between;
		gap: 0 16px;
		padding: 0 12px;
		background: var(--docs-bg-default);
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.demo-tabs,
	.platform-tabs {
		display: flex;
		align-items: stretch;
		gap: 2px;
	}

	.demo-tabs button,
	.platform-tabs button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		height: 44px;
		padding: 0 10px;
		margin-bottom: -1px;
		font-size: 13px;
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

	@media (min-width: 788px) and (pointer: fine) {
		.demo-tabs button,
		.platform-tabs button {
			min-width: auto;
			height: 40px;
		}
	}

	@media (hover: hover) {
		.demo-tabs button:hover,
		.platform-tabs button:hover {
			color: var(--docs-text-default);
		}
	}

	.demo-tabs button[aria-pressed="true"],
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
		display: flex;
		flex-direction: column;
	}

	.bench-code :global(.code) {
		display: flex;
		flex-direction: column;
		flex: 1;
		margin: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
	}

	.bench-code :global(.code-head) {
		min-height: 36px;
		background: transparent;
	}

	.bench-code :global(.code pre) {
		flex: 1;
		padding: 16px 18px;
		font-size: 12.5px;
		line-height: 1.65;
	}

	.bench-device {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		padding: 20px 18px 16px;
		background: var(--docs-bg-default);
		border-top: 1px solid var(--docs-border-secondary);
	}

	.phone-frame {
		display: none;
		width: 212px;
		aspect-ratio: 634 / 1280;
		overflow: hidden;
		background: var(--docs-media-bg);
		border: 1px solid var(--docs-border);
		border-radius: 20px;
	}

	.phone-frame[data-platform="android"] {
		aspect-ratio: 618 / 1280;
	}

	.phone-frame:only-child,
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
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		font-size: 13px;
		font-weight: 500;
		color: var(--docs-link);
		text-decoration: none;
	}

	@media (min-width: 788px) and (pointer: fine) {
		.bench-doc-link {
			min-height: auto;
		}
	}

	@media (hover: hover) {
		.bench-doc-link:hover {
			text-decoration: underline;
			text-underline-offset: 0.2em;
		}
	}

	.targets {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		border-top: 1px solid var(--docs-border);
		border-bottom: 1px solid var(--docs-border);
	}

	.target {
		padding: 18px 0;
	}

	.target + .target {
		border-top: 1px solid var(--docs-border-secondary);
	}

	.target code {
		display: inline-block;
		font: 500 13px/1.4 var(--docs-mono);
		color: var(--docs-text-default);
	}

	.target p {
		margin: 5px 0 0;
		font-size: 14px;
		line-height: 1.5;
		color: var(--docs-text-secondary);
	}

	.directory,
	.components-section {
		padding-top: 60px;
	}

	h2 {
		margin: 0 0 18px;
		font-family: var(--docs-display);
		font-size: clamp(1.65rem, 3vw, 2.05rem);
		line-height: 1.15;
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
		padding: 20px 0 24px;
		border-top: 1px solid var(--docs-border);
	}

	.section-name {
		font-size: 16.5px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--docs-text-default);
		text-decoration: none;
		transition: color var(--docs-ease);
	}

	@media (hover: hover) {
		.lead-section .section-name:hover,
		.section-entry:hover .section-name {
			color: var(--docs-link);
		}
	}

	.section-desc {
		margin: 5px 0 0;
		font-size: 14.5px;
		line-height: 1.55;
		color: var(--docs-text-secondary);
	}

	.lead-links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 18px;
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
	}

	.lead-links a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--docs-link);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--docs-link) 35%, transparent);
		text-underline-offset: 0.2em;
		transition: text-decoration-color var(--docs-ease);
	}

	@media (min-width: 788px) and (pointer: fine) {
		.lead-links {
			gap: 8px 18px;
			margin-top: 14px;
		}
		.lead-links a {
			min-height: auto;
		}
	}

	@media (hover: hover) {
		.lead-links a:hover {
			text-decoration-color: currentcolor;
		}
	}

	.section-list {
		margin: 0;
		padding: 0;
		list-style: none;
		border-bottom: 1px solid var(--docs-border);
	}

	.section-list li {
		border-top: 1px solid var(--docs-border-secondary);
	}

	.section-entry {
		display: grid;
		grid-template-columns: 32px minmax(0, 1fr);
		gap: 4px 12px;
		align-items: baseline;
		padding: 18px 0;
		text-decoration: none;
	}

	.section-entry .section-desc {
		grid-column: 2;
		margin: 0;
	}

	.component-groups {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 32px;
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
		display: flex;
		align-items: center;
		min-height: 44px;
		padding: 8px 0;
		font-family: var(--docs-mono);
		font-size: 13.5px;
		color: var(--docs-text-default);
		text-decoration: none;
		transition: color var(--docs-ease);
	}

	@media (min-width: 788px) and (pointer: fine) {
		.component-group a {
			min-height: auto;
		}
	}

	@media (hover: hover) {
		.component-group a:hover {
			color: var(--docs-link);
		}
	}

	.home-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 24px;
		margin-top: 72px;
		padding-top: 22px;
		font-size: 13px;
		color: var(--docs-text-tertiary);
		border-top: 1px solid var(--docs-border-secondary);
	}

	.footer-links {
		display: flex;
		gap: 16px;
	}

	.footer-links a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		min-width: 44px;
		color: var(--docs-text-secondary);
		text-decoration: none;
		transition: color var(--docs-ease);
	}

	@media (min-width: 788px) and (pointer: fine) {
		.footer-links {
			gap: 20px;
		}
		.footer-links a {
			min-height: auto;
			min-width: auto;
		}
	}

	@media (hover: hover) {
		.footer-links a:hover {
			color: var(--docs-text-default);
			text-decoration: underline;
			text-underline-offset: 0.2em;
		}
	}

	@media (max-width: 787.98px), (pointer: coarse) {
		.lead-section .section-name {
			display: inline-flex;
			align-items: center;
			min-height: 44px;
		}
	}

	@media (min-width: 788px) {
		.home {
			padding: 0 32px max(84px, env(safe-area-inset-bottom));
		}
		.button.primary {
			min-height: 40px;
		}
		.text-link {
			min-height: auto;
		}
		.hero {
			padding: 48px 0 56px;
		}
		.bench-body {
			grid-template-columns: minmax(0, 1fr) 264px;
		}
		.bench-device {
			border-top: 0;
			border-inline-start: 1px solid var(--docs-border-secondary);
		}
		.phone-frame {
			width: 220px;
		}
		.targets {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.target {
			padding: 20px 24px;
		}
		.target:first-child {
			padding-inline-start: 0;
		}
		.target:last-child {
			padding-inline-end: 0;
		}
		.target + .target {
			border-top: 0;
			border-inline-start: 1px solid var(--docs-border-secondary);
		}
		.section-entry {
			grid-template-columns: 32px 200px minmax(0, 1fr);
			gap: 12px 16px;
		}
		.section-entry .section-desc {
			grid-column: 3;
		}
		.component-groups {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 32px;
		}
	}

	@media (min-width: 1080px) {
		.hero {
			grid-template-columns: minmax(0, 3.8fr) minmax(0, 8.2fr);
			align-items: center;
			gap: 40px;
			padding: 56px 0 60px;
		}
		.bench-body {
			grid-template-columns: minmax(0, 1fr) 260px;
		}
		.phone-frame {
			width: 216px;
		}
		.component-groups {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 28px;
		}
	}
</style>
