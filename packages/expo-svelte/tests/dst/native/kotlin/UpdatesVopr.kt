package expo.modules.svelteupdates

import expo.modules.sveltedst.Digest
import expo.modules.sveltedst.NativeSuiteReport
import expo.modules.sveltedst.SimRng
import expo.modules.sveltedst.checkInv
import expo.modules.sveltedst.wantProbe
import org.json.JSONObject
import java.io.File
import java.nio.file.Files

object UpdatesVopr {
  fun runUpdateStore(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    val root = Files.createTempDirectory("kotlin-vopr-updates-").toFile()
    try {
      val store = UpdateStore(root)
      val cfg = UpdatesConfig(
        enabled = true,
        updateUrl = "https://updates.example.test/manifest",
        runtimeVersion = "1.0.0",
        requestHeaders = mapOf("expo-channel-name" to "production"),
        checkOnLaunch = "ALWAYS",
        launchWaitMs = 0,
        hasEmbeddedUpdate = true,
      )
      val buildTime = 1_767_225_600_000L
      var clockMs = buildTime + 5_000L
      var seq = 1
      val committedIds = ArrayList<String>()
      val blacklistedIds = HashSet<String>()
      var launches = 0
      if (!hunt) {
        // Seed initial index.buildTime in regression mode so BUG-KT-15 is isolated to its dedicated probe.
        store.select(cfg, buildTime, markFailure = false)
      }

      for (step in 1..steps) {
        when (rng.int(0, 6)) {
          0, 1 -> {
            // Commit a new ready update with real bundle file on disk.
            clockMs += 1_000L
            val id = "00000000-0000-4000-8000-${seq++.toString().padStart(12, '0')}"
            val key = "bundle-$id"
            val dest = store.bundleDestination(id)
            dest.parentFile.mkdirs()
            dest.writeText("hbc-$id")
            val upd = StoredUpdate(
              id = id,
              createdAt = clockMs,
              runtimeVersion = "1.0.0",
              status = "ready",
              metadata = JSONObject().put("branch", "prod"),
              url = cfg.updateUrl!!,
              headers = cfg.requestHeaders,
              launchAssetKey = key,
              assets = emptyList(),
            )
            store.commit(upd)
            committedIds.add(id)
          }
          2 -> {
            // Normal boot + confirm healthy.
            val sel = store.select(cfg, buildTime, markFailure = true)
            launches++
            if (sel.update != null) {
              checkInv(sel.update.id !in blacklistedIds, "UpdateStore selected blacklisted update ${sel.update.id}")
              store.markLaunched(sel.update.id)
            }
          }
          3 -> {
            // Unconfirmed kill (1st forgiven, 2nd blacklisted) OR fatal crash (blacklisted immediately).
            val sel = store.select(cfg, buildTime, markFailure = true)
            launches++
            if (sel.update != null) {
              if (rng.bool(40)) {
                store.markFatal(sel.update.id)
                blacklistedIds.add(sel.update.id)
                val next = store.select(cfg, buildTime, markFailure = true)
                checkInv(next.update?.id != sel.update.id, "Fatal update ${sel.update.id} was re-selected on next boot")
              }
            }
          }
          4 -> {
            // Corrupt index.json -> UpdateStore MUST archive & recover cleanly to embedded without crashing.
            File(root, "index.json").writeText("{truncated-corrupt")
            val sel = store.select(cfg, buildTime, markFailure = true)
            checkInv(sel.update == null, "Corrupt index recovery should boot embedded")
            committedIds.clear()
            blacklistedIds.clear()
          }
          5 -> {
            clockMs += 1_000L
            store.rollBackToEmbedded(clockMs)
            val sel = store.select(cfg, buildTime, markFailure = false)
            checkInv(sel.update == null, "After rollBackToEmbedded(now), older updates must not launch")
          }
          6 -> {}
        }
      }

      if (wantProbe(hunt, probe, "BUG-KT-05")) {
        val s2Root = Files.createTempDirectory("kotlin-vopr-null-").toFile()
        try {
          val s2 = UpdateStore(s2Root)
          val id = "00000000-0000-4000-8000-000000009001"
          val dest = s2.bundleDestination(id)
          dest.parentFile.mkdirs()
          dest.writeText("ok")
          s2.commit(
            StoredUpdate(id, buildTime + 50_000L, "1.0.0", "ready", JSONObject(), cfg.updateUrl!!, cfg.requestHeaders, "b", emptyList()),
          )
          val idxFile = File(s2Root, "index.json")
          val json = JSONObject(idxFile.readText())
          json.put("embeddedCreatedAt", JSONObject.NULL)
          idxFile.writeText(json.toString())
          val sel = s2.select(cfg, buildTime, markFailure = false)
          checkInv(
            sel.update?.id == id,
            "[BUG-KT-05] UpdateStore.read() crashed on JSONObject.NULL embeddedCreatedAt and wiped all stored updates",
          )
        } finally {
          s2Root.deleteRecursively()
        }
      }

      if (wantProbe(hunt, probe, "BUG-KT-06")) {
        val s3Root = Files.createTempDirectory("kotlin-vopr-filter-").toFile()
        try {
          val s3 = UpdateStore(s3Root)
          val id = "00000000-0000-4000-8000-000000009002"
          val dest = s3.bundleDestination(id)
          dest.parentFile.mkdirs()
          dest.writeText("ok")
          s3.commit(
            StoredUpdate(id, buildTime + 60_000L, "1.0.0", "ready", JSONObject().put("branch", "staging"), cfg.updateUrl!!, cfg.requestHeaders, "b", emptyList()),
          )
          s3.saveMetadata(null, JSONObject().put("Branch", "prod"))
          val sel = s3.select(cfg, buildTime, markFailure = false)
          checkInv(
            sel.update == null,
            "[BUG-KT-06] UpdateStore.matchesFilters failed to lowercase filter key 'Branch', allowing mismatched branch='staging' update to launch",
          )
        } finally {
          s3Root.deleteRecursively()
        }
      }

      if (wantProbe(hunt, probe, "BUG-KT-07")) {
        val s4Root = Files.createTempDirectory("kotlin-vopr-resurrect-").toFile()
        try {
          val s4 = UpdateStore(s4Root)
          val id = "00000000-0000-4000-8000-000000009003"
          val dest = s4.bundleDestination(id)
          dest.parentFile.mkdirs()
          dest.writeText("crash")
          val upd = StoredUpdate(id, buildTime + 70_000L, "1.0.0", "ready", JSONObject(), cfg.updateUrl!!, cfg.requestHeaders, "b", emptyList())
          s4.commit(upd)
          s4.select(cfg, buildTime, markFailure = false)
          s4.markFatal(id)
          val afterFatal = s4.select(cfg, buildTime, markFailure = true)
          checkInv(afterFatal.update == null, "Fatal update should be blacklisted")
          dest.parentFile.mkdirs()
          dest.writeText("crash")
          s4.commit(upd)
          val afterRecommit = s4.select(cfg, buildTime, markFailure = false)
          checkInv(
            afterRecommit.update == null,
            "[BUG-KT-07] UpdateStore.commit() resurrected previously fatal-blacklisted update $id back to status='ready'",
          )
        } finally {
          s4Root.deleteRecursively()
        }
      }

          // HUNT BUG-KT-15 (organically discovered on seed 0x7f4a7c15cafe0002):
          // On a fresh store (or after corrupt index recovery before select() persists buildTime),
          // commit() + rollBackToEmbedded() leaves index.buildTime == 0L. The next select(cfg, buildTime)
          // sees `index.buildTime (0L) != buildTime` and WIPES `index.embeddedCreatedAt = null`,
          // silently discarding the rollback directive and launching the rolled-back update!
          if (wantProbe(hunt, probe, "BUG-KT-15")) {
            val s5Root = Files.createTempDirectory("kotlin-vopr-rb-zero-bt-").toFile()
            try {
              val s5 = UpdateStore(s5Root)
              val id = "00000000-0000-4000-8000-000000009004"
              val dest = s5.bundleDestination(id)
              dest.parentFile.mkdirs()
              dest.writeText("rolled-back-bundle")
              s5.commit(
                StoredUpdate(id, buildTime + 10_000L, "1.0.0", "ready", JSONObject(), cfg.updateUrl!!, cfg.requestHeaders, "b", emptyList()),
              )
              s5.rollBackToEmbedded(buildTime + 20_000L)
              val sel = s5.select(cfg, buildTime, markFailure = false)
              checkInv(
                sel.update == null,
                "[BUG-KT-15] UpdateStore.select() treated uninitialized buildTime=0L as a binary upgrade and wiped rollBackToEmbedded, launching rolled-back update ${sel.update?.id}",
              )
            } finally {
              s5Root.deleteRecursively()
            }
          }

      val digest = Digest().mix(launches).mix(seq).hex()
      return NativeSuiteReport("updates", true, steps, digest)
    } finally {
      root.deleteRecursively()
    }
  }
}
