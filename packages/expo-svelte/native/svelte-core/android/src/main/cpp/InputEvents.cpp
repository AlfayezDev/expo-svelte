#include "InputEvents.h"

#include <fbjni/fbjni.h>

#include <string>

#include "DirectEngineBridge.h"
#include "DirectEngineJsi.h"
#include "WireConstants.h"

using namespace facebook;
using namespace facebook::jni;
namespace bridge = expo::sveltecore::bridge;

namespace expo::svelteengine {

namespace {

inline std::string toStd(jni::alias_ref<jstring> s) {
  return s ? s->toStdString() : std::string();
}

void input(
    jni::alias_ref<jclass>,
    jint tag,
    jint kind,
    jni::alias_ref<jstring> text,
    jint eventCount,
    jint selStart,
    jint selEnd) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  const bool hasText = (kind == 0 || kind == 3 || kind == 4 || kind == 5);
  std::string s = hasText ? toStd(text) : std::string();
  bridge::dispatchInput(sess, androidWakeNoop, tag, kind, eventCount, selStart, selEnd, hasText ? &s : nullptr);
}

void inputContentSize(jni::alias_ref<jclass>, jint tag, jfloat widthDp, jfloat heightDp) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchInputContentSize(sess, androidWakeNoop, tag, widthDp, heightDp);
}

void inputScroll(jni::alias_ref<jclass>, jint tag, jfloat xDp, jfloat yDp, jfloat widthDp, jfloat heightDp) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchInputScroll(sess, androidWakeNoop, tag, xDp, yDp, widthDp, heightDp, bridge::steadyNowMs());
}

void switchChange(jni::alias_ref<jclass>, jint tag, jboolean value) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchSwitchChange(sess, androidWakeNoop, tag, value == JNI_TRUE);
}

void image(
    jni::alias_ref<jclass>,
    jint tag,
    jint kind,
    jfloat width,
    jfloat height,
    jni::alias_ref<jstring> uri,
    jni::alias_ref<jstring> error) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  std::string s;
  const std::string *payload = nullptr;
  if (kind == 1) {
    s = toStd(uri);
    payload = &s;
  } else if (kind == 2) {
    s = toStd(error);
    payload = &s;
  }
  bridge::dispatchImage(sess, androidWakeNoop, tag, kind, width, height, payload);
}

void modal(jni::alias_ref<jclass>, jint tag, jint kind) {
  if (!expo::sveltecore::isDirectTag(tag) || kind < 0 || kind >= 3) return;
  auto sess = androidBridgeSession();
  bridge::dispatchModal(sess, androidWakeNoop, tag, kind);
}

void accessibilityAction(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> name) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  const std::string s = toStd(name);
  bridge::dispatchAccessibilityAction(sess, androidWakeNoop, tag, s);
}

void modalSize(jni::alias_ref<jclass>, jint tag, jfloat widthDp, jfloat heightDp) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchModal(sess, androidWakeNoop, tag, 3, widthDp, heightDp);
}

// Navigation events (`expo.modules.svelteengine.NavEvents`).
void pushNav(jint tag, expo::sveltecore::DirectEventKind kind, int32_t i0 = 0, float f0 = 0.f, float f1 = 0.f, const std::string *key = nullptr) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchNav(sess, androidWakeNoop, tag, kind, i0, f0, f1, key);
}

void navDismissed(jni::alias_ref<jclass>, jint tag) { pushNav(tag, expo::sveltecore::DirectEventKind::NavDismissed); }
void navExited(jni::alias_ref<jclass>, jint tag) { pushNav(tag, expo::sveltecore::DirectEventKind::NavExited); }
void navAppear(jni::alias_ref<jclass>, jint tag) { pushNav(tag, expo::sveltecore::DirectEventKind::NavAppear); }
void navDisappear(jni::alias_ref<jclass>, jint tag) { pushNav(tag, expo::sveltecore::DirectEventKind::NavDisappear); }
void navCancel(jni::alias_ref<jclass>, jint tag) { pushNav(tag, expo::sveltecore::DirectEventKind::NavCancel); }
void navDetentChange(jni::alias_ref<jclass>, jint tag, jint index, jfloat fraction) {
  pushNav(tag, expo::sveltecore::DirectEventKind::NavDetentChange, index, fraction);
}
void navMetrics(jni::alias_ref<jclass>, jint tag, jfloat height, jfloat inset) {
  pushNav(tag, expo::sveltecore::DirectEventKind::NavMetrics, 0, height, inset);
}
void navSelect(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> key, jint index) {
  const std::string s = toStd(key);
  pushNav(tag, expo::sveltecore::DirectEventKind::NavSelect, index, 0.f, 0.f, &s);
}
void navPress(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> key, jint index) {
  const std::string s = toStd(key);
  pushNav(tag, expo::sveltecore::DirectEventKind::NavPress, index, 0.f, 0.f, &s);
}

}  // namespace

void registerViewEventNatives() {
  jni::findClassStatic("expo/modules/svelteengine/ViewEvents")
      ->registerNatives({
          makeNativeMethod("input", input),
          makeNativeMethod("inputContentSize", inputContentSize),
          makeNativeMethod("inputScroll", inputScroll),
          makeNativeMethod("switchChange", switchChange),
          makeNativeMethod("image", image),
          makeNativeMethod("modal", modal),
          makeNativeMethod("accessibilityAction", accessibilityAction),
          makeNativeMethod("modalSize", modalSize),
      });
}

void registerNavEventNatives() {
  jni::findClassStatic("expo/modules/svelteengine/NavEvents")
      ->registerNatives({
          makeNativeMethod("dismissed", navDismissed),
          makeNativeMethod("exited", navExited),
          makeNativeMethod("appear", navAppear),
          makeNativeMethod("disappear", navDisappear),
          makeNativeMethod("detentChange", navDetentChange),
          makeNativeMethod("metrics", navMetrics),
          makeNativeMethod("cancel", navCancel),
          makeNativeMethod("select", navSelect),
          makeNativeMethod("press", navPress),
      });
}

}  // namespace expo::svelteengine
