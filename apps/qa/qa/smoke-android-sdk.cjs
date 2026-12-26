// A config plugin for the Android smoke app only: aligns third-party Android library subprojects whose
// `compileSdk` is hardcoded below the root project's `compileSdkVersion` (e.g. `mixpanel-react-native`
// hardcodes `compileSdkVersion 34`, which fails `:mixpanel-react-native:checkReleaseAarMetadata` against
// `androidx.activity:activity:1.10.1` [>= 35] and `com.facebook.fbjni:fbjni:0.8.1` [>= 36]).
const { withProjectBuildGradle } = require("@expo/config-plugins");

const BEGIN = "// expo-svelte-qa: align Android library compileSdk (generated, do not edit)";
const END = "// expo-svelte-qa: end of Android library compileSdk alignment";

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const BLOCK = [
	BEGIN,
	"subprojects { subproject ->",
	"  def alignSdk = { project ->",
	"    if (project.plugins.hasPlugin('com.android.library') && project.extensions.findByName('android') != null) {",
	"      def rawRootSdk = rootProject.ext.has('compileSdkVersion') ? rootProject.ext.compileSdkVersion : 36",
	"      def targetSdk = (rawRootSdk instanceof Number) ? rawRootSdk.intValue() : (rawRootSdk.toString().split('\\\\.')[0] as Integer)",
	"      def minCompileSdk = Math.max(36, targetSdk)",
	"      def androidExt = project.extensions.getByName('android')",
	"      def current = null",
	"      if (androidExt.hasProperty('compileSdk') && androidExt.compileSdk != null) {",
	"        current = androidExt.compileSdk as Integer",
	"      } else if (androidExt.hasProperty('compileSdkVersion') && androidExt.compileSdkVersion != null) {",
	"        def m = (androidExt.compileSdkVersion.toString() =~ /(\\d+)/)",
	"        if (m.find()) current = m.group(1) as Integer",
	"      }",
	"      if (current != null && current < minCompileSdk) {",
	"        androidExt.compileSdk = minCompileSdk",
	"      }",
	"    }",
	"  }",
	"  if (subproject.state.executed) {",
	"    alignSdk(subproject)",
	"  } else {",
	"    subproject.afterEvaluate { project -> alignSdk(project) }",
	"  }",
	"}",
	END,
].join("\n");

/** @param {string} contents */
function applySmokeAndroidSdk(contents) {
	const stripped = contents.replace(new RegExp(`\\n?${escapeRegExp(BEGIN)}[\\s\\S]*?${escapeRegExp(END)}\\n?`), "\n");
	const trimmed = stripped.replace(/\n+$/, "");
	return `${trimmed}\n\n${BLOCK}\n`;
}

/** @param {import("@expo/config-types").ExpoConfig} config */
function withSmokeAndroidSdk(config) {
	return withProjectBuildGradle(config, (projectGradle) => {
		if (projectGradle.modResults.language !== "groovy") return projectGradle;
		projectGradle.modResults.contents = applySmokeAndroidSdk(projectGradle.modResults.contents);
		return projectGradle;
	});
}

withSmokeAndroidSdk.applySmokeAndroidSdk = applySmokeAndroidSdk;
module.exports = withSmokeAndroidSdk;
