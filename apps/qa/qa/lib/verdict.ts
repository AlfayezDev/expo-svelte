import { bundleChecks, checksOf, missingPlaces } from "./foreign.ts";
import type {
	A11yFile,
	BootFile,
	CrashReport,
	ForeignFile,
	GesturesFile,
	LabFile,
	ParityFile,
	ResilienceFile,
	SoakFile,
} from "./types.ts";
import type { UpdatesFile } from "./updates.ts";

/**
 * Pure pass/fail verdict rules for `native-qa` suites (`#187`): every command that runs device checks,
 * gestures, foreign views, accessibility, probes, parity, resilience, boot, soak, or updates must exit
 * non-zero when any assertion, scenario, crash, or incomplete run fails instead of exiting 0 silently.
 */

export function gesturesFailures(file: GesturesFile): string[] {
	const failures: string[] = [];
	if (file.launches.length === 0) failures.push("no gesture launches ran");
	for (const launch of file.launches) {
		if (!launch.complete) failures.push(`${launch.input}: launch incomplete`);
		for (const crash of launch.crashes) failures.push(`${launch.input} crash: ${crash}`);
		for (const err of launch.jsErrors) failures.push(`${launch.input} jsError: ${err}`);
		for (const warn of launch.engineWarnings) failures.push(`${launch.input} engineWarning: ${warn}`);
		for (const err of launch.harnessErrors) failures.push(`${launch.input} harnessError: ${err}`);
		for (const scenario of launch.scenarios) {
			if (scenario.verdict === "fail") failures.push(`${launch.input} ${scenario.name}: ${scenario.summary || "failed"}`);
		}
		const seen = new Set(launch.scenarios.map((scenario) => scenario.name));
		const missing = launch.asked.filter((name) => !seen.has(name));
		if (missing.length > 0) failures.push(`${launch.input}: missing scenarios (${missing.join(", ")})`);
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

const unavailableSkipMarker = "not linked in this build";

export function isUnavailableLibrarySkip(why: string): boolean {
	return why.toLowerCase().includes(unavailableSkipMarker);
}

export function foreignFailures(file: ForeignFile): string[] {
	const failures: string[] = [];
	if (file.launches.length === 0) failures.push("no foreign launches ran");
	for (const launch of file.launches) {
		if (!launch.complete) failures.push(`${launch.name}: launch incomplete`);
		if (launch.interrupted) failures.push(`${launch.name}: interrupted by ${launch.interrupted.by}`);
		for (const crash of launch.crashes) failures.push(`${launch.name} crash: ${crash}`);
		for (const err of launch.jsErrors) failures.push(`${launch.name} jsError: ${err}`);
		for (const warn of launch.engineWarnings) failures.push(`${launch.name} engineWarning: ${warn}`);
		for (const line of launch.unparsedLines ?? []) failures.push(`${launch.name} unreadable line: ${line}`);
	}
	for (const line of file.unparsed ?? []) failures.push(`unreadable foreign line: ${line}`);
	for (const check of file.checks) {
		if (!check.passed) failures.push(`${check.library} ${check.where}: ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
	}
	for (const check of file.leftovers) {
		if (!check.passed) failures.push(`leftovers ${check.where}: ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
	}
	const leftoverLaunch = file.launches.find((launch) => launch.name === "leftovers");
	if (leftoverLaunch?.complete && file.leftovers.length === 0) {
		failures.push("leftovers: completed with 0 checks logged");
	}
	const unavailableLibraries = new Set<string>();
	for (const library of file.asked) {
		const ownChecks = checksOf(file, library);
		const ownUnavailable = file.skips.filter((entry) => entry.library === library && isUnavailableLibrarySkip(entry.why));
		if (ownChecks.length === 0 && ownUnavailable.length > 0) {
			unavailableLibraries.add(library);
			continue;
		}
		if (ownChecks.length === 0) {
			failures.push(`${library}: 0 checks logged`);
			continue;
		}
		const missing = missingPlaces(file, library);
		if (missing.length > 0) failures.push(`${library}: never opened ${missing.join(", ")}`);
	}
	const testedLibraries = file.asked.filter((library) => !unavailableLibraries.has(library));
	if (file.asked.length > 0 && testedLibraries.length === 0) {
		failures.push(`none of the asked libraries (${file.asked.join(", ")}) were linked in this build`);
	}
	if (file.bundle !== null) {
		for (const check of bundleChecks(file.bundle, testedLibraries)) {
			if (!check.passed) failures.push(`${check.library} bundle: ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
		}
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function a11yFailures(file: A11yFile): string[] {
	const failures: string[] = [];
	if (file.aborted !== null) failures.push(`aborted: ${file.aborted}`);
	if (file.screens.length === 0) failures.push("no screens checked");
	for (const screen of file.screens) {
		if (screen.error !== null) failures.push(`${screen.name}: error (${screen.error})`);
		if (screen.unreachable > 0) failures.push(`${screen.name}: ${screen.unreachable} unreachable`);
		if (screen.unlabeled > 0) failures.push(`${screen.name}: ${screen.unlabeled} unlabeled`);
		if (screen.notActionable > 0) failures.push(`${screen.name}: ${screen.notActionable} not actionable`);
		if ((screen.stateMismatches ?? 0) > 0) failures.push(`${screen.name}: ${screen.stateMismatches} state mismatches`);
		if (screen.orderViolations > 0) failures.push(`${screen.name}: ${screen.orderViolations} order violations`);
		if (screen.titleFirst === false) failures.push(`${screen.name}: title not first`);
		if (screen.focusLeaks > 0) failures.push(`${screen.name}: ${screen.focusLeaks} focus leaks`);
		if (screen.stable === false) failures.push(`${screen.name}: tree not settled`);
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function labFailures(file: LabFile): string[] {
	const failures: string[] = [];
	if (file.runs.length === 0) failures.push("no lab runs executed");
	for (const [index, run] of file.runs.entries()) {
		const label = `run ${index + 1}`;
		if (!run.complete) failures.push(`${label}: incomplete`);
		if (run.interrupted) failures.push(`${label}: interrupted by ${run.interrupted.by}`);
		for (const crash of run.crashes) failures.push(`${label} crash: ${crash}`);
		for (const err of run.jsErrors) failures.push(`${label} jsError: ${err}`);
		if ((run.jsErrorCount ?? 0) > 0) failures.push(`${label}: ${run.jsErrorCount} console.error call(s)`);
		for (const warn of run.engineWarnings) failures.push(`${label} engineWarning: ${warn}`);
		for (const line of run.unparsedLines ?? []) failures.push(`${label} unreadable line: ${line}`);
		if (run.checks && run.checks.failed > 0) {
			failures.push(`${label} checks: ${run.checks.failed} failed (${run.checks.failures.slice(0, 5).join(", ")})`);
		}
		for (const scenario of run.scenarios) {
			if (scenario.verdict === "fail") failures.push(`${label} ${scenario.name}: ${scenario.summary || "failed"}`);
		}
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function parityFailures(file: ParityFile): string[] {
	const failures: string[] = [];
	if (file.aborted !== null) failures.push(`aborted: ${file.aborted}`);
	if (file.mode === "check" && file.cases.length === 0) failures.push("no parity cases checked");
	for (const entry of file.cases) {
		if (entry.verdict === "fail" || entry.verdict === "unstable" || entry.verdict === "error") {
			failures.push(`${entry.name}: ${entry.verdict}${entry.detail ? ` (${entry.detail})` : ""}`);
		}
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function resilienceFailures(file: ResilienceFile): string[] {
	const failures: string[] = [];
	if (file.aborted !== null) failures.push(`aborted: ${file.aborted}`);
	if (file.steps.length === 0) failures.push("no resilience steps ran");
	for (const step of file.steps) {
		if (!step.ok) failures.push(`step ${step.index} (${step.name}): ${step.failures.join("; ") || "failed"}`);
	}
	for (const err of file.restoreFailures ?? []) failures.push(`restore failure: ${err}`);
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function bootFailures(file: BootFile): string[] {
	const failures: string[] = [];
	const all = [...file.warm.map((l) => ["warm", l] as const), ...file.cold.map((l) => ["cold", l] as const)];
	if (all.length === 0) failures.push("no boot launches measured");
	for (const [kind, launch] of all) {
		if (launch.error !== null) failures.push(`${kind} ${launch.index}: ${launch.error}`);
		if (launch.crashes > 0) failures.push(`${kind} ${launch.index}: ${launch.crashes} crash(es)`);
		if ((launch.jsErrors ?? 0) > 0) failures.push(`${kind} ${launch.index}: ${launch.jsErrors} jsError(s)`);
		if (launch.engineWarnings > 0) failures.push(`${kind} ${launch.index}: ${launch.engineWarnings} engine warning(s)`);
	}
	if ((file.crashReports?.length ?? 0) > 0) {
		failures.push(`${file.crashReports?.length} iOS crash report(s) recorded`);
	}
	return failures;
}

export function soakFailures(file: SoakFile): string[] {
	const failures: string[] = [];
	if (!file.complete) failures.push("soak incomplete");
	for (const crash of file.crashes) failures.push(`crash: ${crash}`);
	for (const err of file.jsErrors) failures.push(`jsError: ${err}`);
	for (const warn of file.engineWarnings) failures.push(`engineWarning: ${warn}`);
	return failures;
}

export function updatesFailures(file: UpdatesFile): string[] {
	const failures: string[] = [];
	const { good, bads, cleanup, errors, unexpectedFaults } = file.scenario;
	for (const err of errors) failures.push(`error: ${err}`);
	if (!good.applied) failures.push("good update was not applied");
	for (const bad of bads) {
		if (!bad.rolledBack) failures.push(`bad update (${bad.fault}) did not roll back`);
		if (bad.retried > 0) failures.push(`bad update (${bad.fault}) was retried ${bad.retried} time(s)`);
	}
	if (!cleanup.healthy) failures.push("channel cleanup did not leave a healthy update");
	if ((unexpectedFaults ?? 0) > 0) failures.push(`${unexpectedFaults} unexpected fault(s)`);
	return failures;
}

export type ProbeIndexEntry = { name: string; error: string | null; file: string };
export type ProbeIndex = { probes: ProbeIndexEntry[] };
export type ProbeStep = {
	name?: string;
	escaped?: unknown;
	dismissible?: boolean;
	entriesBefore?: number;
	entriesAfter?: number;
	entries?: number;
	presentedAfter?: number;
	focus?: { overlap?: number } | null;
	[key: string]: unknown;
};
export type ProbeFilePayload = { name?: string; error?: string | null; steps?: ProbeStep[] };

const nonDismissiblePattern = /\b(?:non[- ]?dismissible|undismissible|prevent[- ]?dismiss|locked)\b/i;

/**
 * Evaluates behavioral assertions for an individual iOS probe JSON (`dismissal.json`, `reset-*`, `back-*`, `keyboard*`).
 * Specifically catches regressions such as `dismissal.json` returning `escaped: false` on dismissible
 * `push`/`modal`/`transparentModal`/`sheet`/`formSheet` screens, or `escaped: true` on non-dismissible screens.
 */
export function probeFileFailures(probeName: string, payload: ProbeFilePayload): string[] {
	const failures: string[] = [];
	if (payload.error) {
		failures.push(`${probeName}: ${payload.error}`);
		return failures;
	}
	const steps = Array.isArray(payload.steps) ? payload.steps : [];
	if (probeName === "dismissal") {
		if (steps.length === 0) {
			failures.push("dismissal: recorded 0 steps");
			return failures;
		}
		for (const step of steps) {
			const label = typeof step.name === "string" && step.name.length > 0 ? step.name : "unnamed step";
			const nonDismissible = step.dismissible === false || nonDismissiblePattern.test(label);
			if (nonDismissible) {
				if (step.escaped !== false) {
					failures.push(`dismissal (${label}): escaped=${String(step.escaped)} (expected false on non-dismissible screen)`);
				}
				if (typeof step.entriesBefore === "number" && typeof step.entriesAfter === "number" && step.entriesAfter !== step.entriesBefore) {
					failures.push(`dismissal (${label}): entries changed ${step.entriesBefore} -> ${step.entriesAfter} on non-dismissible screen`);
				}
			} else {
				if (step.escaped !== true) {
					failures.push(`dismissal (${label}): escaped=${String(step.escaped)} (expected true)`);
				}
				if (typeof step.entriesBefore === "number" && typeof step.entriesAfter === "number" && !(step.entriesAfter < step.entriesBefore)) {
					failures.push(`dismissal (${label}): entries did not pop (${step.entriesBefore} -> ${step.entriesAfter})`);
				}
				if (typeof step.presentedAfter === "number" && step.presentedAfter !== 0) {
					failures.push(`dismissal (${label}): presentedAfter=${step.presentedAfter} (expected 0)`);
				}
			}
		}
		return failures;
	}
	if (/^(?:reset|back)-(?:form|modal|sheet)$/.test(probeName)) {
		const finalStep = steps.at(-1);
		if (!finalStep) {
			failures.push(`${probeName}: recorded 0 steps`);
		} else {
			if (typeof finalStep.presentedAfter === "number" && finalStep.presentedAfter !== 0) {
				failures.push(`${probeName}: final presentedAfter=${finalStep.presentedAfter} (expected 0)`);
			}
			if (typeof finalStep.entries === "number" && finalStep.entries !== 1) {
				failures.push(`${probeName}: final entries=${finalStep.entries} (expected 1)`);
			}
		}
		return failures;
	}
	if (probeName === "keyboard" || probeName === "keyboard-sheet") {
		const focused = steps.find((step) => step.name === "focused");
		const overlap = focused?.focus && typeof focused.focus === "object" ? focused.focus.overlap : undefined;
		if (typeof overlap === "number" && overlap > 0) {
			failures.push(`${probeName}: keyboard overlap ${overlap} > 0`);
		}
		return failures;
	}
	return failures;
}

export type ProbeRunVerdict = {
	ok: boolean;
	perProbe: Record<string, string[]>;
	failures: string[];
};

export function evaluateProbeRun(
	index: ProbeIndex,
	payloads: Readonly<Record<string, ProbeFilePayload | null | undefined>>,
	crashReports?: readonly CrashReport[],
): ProbeRunVerdict {
	const perProbe: Record<string, string[]> = {};
	const failures: string[] = [];
	if (index.probes.length === 0) failures.push("no probes recorded in index.json");
	for (const probe of index.probes) {
		const own: string[] = [];
		if (probe.error) {
			own.push(`${probe.name}: ${probe.error}`);
		} else {
			const payload = payloads[probe.file] ?? payloads[probe.name];
			if (!payload) own.push(`${probe.name}: missing probe payload file ${probe.file}`);
			else own.push(...probeFileFailures(probe.name, payload));
		}
		perProbe[probe.name] = own;
		failures.push(...own);
	}
	if ((crashReports?.length ?? 0) > 0) {
		failures.push(`${crashReports?.length} iOS crash report(s) recorded`);
	}
	return { ok: failures.length === 0, perProbe, failures };
}

/** Prints a concise FAIL summary and sets `process.exitCode = 1` when `failures` is non-empty. */
export function applySuiteVerdict(suiteName: string, failures: readonly string[], limit = 20): boolean {
	if (failures.length === 0) return true;
	console.log(`${suiteName}: FAIL (${failures.length} issue${failures.length === 1 ? "" : "s"})`);
	for (const line of failures.slice(0, limit)) console.log(`  FAIL ${line}`);
	if (failures.length > limit) console.log(`  ... and ${failures.length - limit} more`);
	process.exitCode = 1;
	return false;
}
