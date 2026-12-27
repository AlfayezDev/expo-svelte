# Push on Android names Firebase Messaging in two classes (SveltePushMessagingService, PushFirebase), but Firebase is in the app only when the config plugin added it
# (capabilities.push.android). An app without push has neither class's Firebase side, and never loads them (the service is not in its manifest; the module checks the
# `expo.modules.sveltepush.enabled` meta-data first): R8 is told not to stop on the references it cannot resolve.
-dontwarn com.google.firebase.messaging.**
-dontwarn com.google.android.gms.tasks.**

# Room creates its database class by reflection, through its constructor without arguments. react-native-maps brings WorkManager, whose Room (2.5.0) ships the rule
# `-keep class * extends androidx.room.RoomDatabase`, which keeps the class and, in the strict full mode of keep rules that Android Gradle plugin 9 turns on, not the
# constructor: the app then dies when WorkManager starts ("Failed to create an instance of class androidx.work.impl.WorkDatabase"). Later Room versions ship this rule themselves.
-keep class * extends androidx.room.RoomDatabase { <init>(); }

# Keep all @DoNotStrip native/JNI callbacks self-contained even under R8 full mode.
-keep,allowobfuscation @interface com.facebook.proguard.annotations.DoNotStrip
-keep @com.facebook.proguard.annotations.DoNotStrip class *
-keepclassmembers class * {
  @com.facebook.proguard.annotations.DoNotStrip *;
}

# Direct Svelte Engine JNI entry points called from C++20 `DirectEngineJsi.cpp` and `Affinity.cpp` by class & method name.
-keep class expo.modules.svelteengine.Affinity {
  native <methods>;
}
-keep class expo.modules.svelteengine.TextLayouts {
  public static float[] measureDirect(...);
  public static long measureDirectSingle(...);
  public static long measureInputDirect(...);
  public static void clearDirectPreparedBatch();
  public static java.lang.Object[] takeDirectPreparedBatch(int[]);
}
-keep class expo.modules.svelteengine.MountingManager {
  public void onTransaction(int, int[], java.lang.String[], java.lang.Object[]);
  public void onDirectWake();
  public void submitMotionBatch(int[], float[]);
  public void submitGestureBatch(int[], float[]);
  public int[] drainReclaimedDirectSlots();
}
# Optional `@expo-svelte/foreign` Fabric slot bridge instantiated via reflection when compiled in.
-keep class expo.modules.svelteengine.ForeignViews {
  <init>();
}
# Preserve Direct Engine view class names (`EngineView`, `EngineText`, `EngineBlur`, etc.) and disallow R8
# class merging/renaming inside `views` (including nested/anonymous listeners like `views/a`) while allowing shrinking.
-keepnames class expo.modules.svelteengine.views.**
-keepnames class expo.modules.svelteengine.views.**$*
-keep,allowshrinking class expo.modules.svelteengine.views.**
-keep,allowshrinking class expo.modules.svelteengine.views.**$*
