package expo.modules.svelteengine

/**
 * The switches the QA lab turns with a launch intent: `--ez svelteEngine false`, `?boost=0`, and `?spare=0` on a launch link.
 * Only the QA app and debuggable builds read them; release builds ignore them.
 */
class LabSwitches(
  /** False when the lab explicitly disabled the engine. */
  val engineEnabled: Boolean,
  /** False when the lab switched off the boost that a commit of many animated nodes asks for (`?boost=0`). */
  val animatedBoost: Boolean = true,
  /** False when the lab switched off the input that is built ahead of time (`?spare=0`). */
  val inputSpare: Boolean = true,
) {
  companion object {
    /** The QA variant's package (`app.config.ts`: `dev.alfayez.exposvelte.qa` unless `APP_VARIANT=production`). */
    const val QA_PACKAGE = "dev.alfayez.exposvelte.qa"

    /** Whether the app reads the lab switches: the QA app, or a build that is debuggable anyway. */
    fun allowed(packageName: String, debuggable: Boolean): Boolean = debuggable || packageName == QA_PACKAGE

    inline fun read(
      packageName: String,
      debuggable: Boolean,
      engineExtra: () -> Boolean?,
      query: (String) -> String?,
    ): LabSwitches {
      if (!allowed(packageName, debuggable)) {
        return LabSwitches(engineEnabled = true)
      }
      return LabSwitches(
        engineEnabled = engineExtra() != false,
        animatedBoost = query("boost") != "0",
        inputSpare = query("spare") != "0",
      )
    }
  }
}
