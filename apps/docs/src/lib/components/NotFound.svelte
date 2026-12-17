<script lang="ts">
	import { resolve } from "$app/paths";
	import { search } from "#lib/state/ui.svelte";
</script>

<main id="main" class="not-found">
	<p class="status">404</p>
	<h1>Page not found</h1>
	<p class="lead">There is no page at this address. It may have moved, or the link may be wrong.</p>
	<div class="actions">
		<a class="button primary" href={resolve("/docs/[slug]", { slug: "introduction" })}>Read the guide</a>
		<a class="button" href={resolve("/")}>Home</a>
		<button class="button" type="button" onclick={() => (search.open = true)}>Search</button>
	</div>
</main>

<style>
	.not-found {
		max-width: 560px;
		margin: 0 auto;
		padding: 96px 16px 120px;
		text-align: center;
	}

	.status {
		margin: 0;
		font: 500 13px/1 var(--docs-mono);
		color: var(--docs-text-tertiary);
	}

	h1 {
		margin: 12px 0 0;
		font-family: var(--docs-display);
		font-size: clamp(2rem, 4vw, 2.5rem);
		line-height: 1.15;
		font-weight: 500;
		letter-spacing: -0.02em;
		text-wrap: balance;
	}

	.lead {
		margin: 12px 0 0;
		color: var(--docs-text-secondary);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 10px;
		margin-top: 28px;
	}

	.button {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0 18px;
		font-size: 14px;
		font-weight: 500;
		color: var(--docs-text-default);
		text-decoration: none;
		background: var(--docs-bg-default);
		border: 1px solid var(--docs-border);
		border-radius: var(--docs-radius-md);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			border-color var(--docs-ease),
			transform var(--docs-ease);
	}

	@media (min-width: 788px) and (pointer: fine) {
		.button {
			min-height: 40px;
		}
	}

	@media (hover: hover) {
		.button:hover {
			background: var(--docs-bg-subtle);
			border-color: var(--docs-border-strong);
		}
	}

	.button:active {
		transform: scale(0.97);
	}

	.button.primary {
		color: var(--accent-button-fg);
		background: var(--accent-button);
		border-color: transparent;
	}

	@media (hover: hover) {
		.button.primary:hover {
			background: var(--accent-button-hover);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.button {
			transition:
				background-color var(--docs-ease),
				border-color var(--docs-ease);
		}
		.button:active {
			transform: none;
		}
	}
</style>
