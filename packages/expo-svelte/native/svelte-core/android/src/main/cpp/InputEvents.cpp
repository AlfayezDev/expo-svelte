#include "InputEvents.h"

#include <fbjni/fbjni.h>

#include <chrono>
#include <string>

#include "DirectEngineJsi.h"

using namespace facebook;
using namespace facebook::jni;

namespace expo::svelteengine {

namespace {

std::string toStd(jni::alias_ref<jstring> s) {
  return s ? s->toStdString() : std::string();
}

void pushDirectNav(
    jint tag,
    expo::sveltecore::DirectEventKind kind,
    int32_t i0 = 0,
    float f0 = 0.f,
    float f1 = 0.f,
    const std::string *strPayload = nullptr) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = kind;
  rec.tag = tag;
  rec.i0 = i0;
  rec.f[0] = f0;
  rec.f[1] = f1;
  pushDirectEvent(rec, strPayload);
}

// Input kinds (ViewEvents.INPUT_*).
void input(
    jni::alias_ref<jclass>,
    jint tag,
    jint kind,
    jni::alias_ref<jstring> text,
    jint eventCount,
    jint selStart,
    jint selEnd) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.tag = tag;
  rec.i0 = eventCount;
  rec.i1 = selStart;
  rec.i2 = selEnd;
  std::string s;
  switch (kind) {
    case 0:
      rec.kind = expo::sveltecore::DirectEventKind::InputChange;
      s = toStd(text);
      pushDirectEvent(rec, &s);
      break;
    case 1:
      rec.kind = expo::sveltecore::DirectEventKind::InputFocus;
      pushDirectEvent(rec);
      break;
    case 2:
      rec.kind = expo::sveltecore::DirectEventKind::InputBlur;
      pushDirectEvent(rec);
      break;
    case 3:
      rec.kind = expo::sveltecore::DirectEventKind::InputEndEditing;
      s = toStd(text);
      pushDirectEvent(rec, &s);
      break;
    case 4:
      rec.kind = expo::sveltecore::DirectEventKind::InputSubmitEditing;
      s = toStd(text);
      pushDirectEvent(rec, &s);
      break;
    case 5:
      rec.kind = expo::sveltecore::DirectEventKind::InputKeyPress;
      s = toStd(text);
      pushDirectEvent(rec, &s);
      break;
    case 6:
      rec.kind = expo::sveltecore::DirectEventKind::InputSelectionChange;
      pushDirectEvent(rec);
      break;
    default: break;
  }
}

void inputContentSize(jni::alias_ref<jclass>, jint tag, jfloat widthDp, jfloat heightDp) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::InputContentSizeChange;
  rec.tag = tag;
  rec.f[0] = widthDp;
  rec.f[1] = heightDp;
  pushDirectEvent(rec);
}

void inputScroll(jni::alias_ref<jclass>, jint tag, jfloat xDp, jfloat yDp, jfloat widthDp, jfloat heightDp) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::InputScroll;
  rec.tag = tag;
  rec.f[0] = xDp;
  rec.f[1] = yDp;
  rec.f[2] = widthDp;
  rec.f[3] = heightDp;
  rec.timestampMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
  pushDirectEvent(rec);
}

void switchChange(jni::alias_ref<jclass>, jint tag, jboolean value) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::SwitchChange;
  rec.tag = tag;
  rec.i0 = value == JNI_TRUE ? 1 : 0;
  pushDirectEvent(rec);
}

// Image kinds (ViewEvents.IMAGE_*): 0 loadStart, 1 load, 2 error, 3 loadEnd.
void image(
    jni::alias_ref<jclass>,
    jint tag,
    jint kind,
    jfloat width,
    jfloat height,
    jni::alias_ref<jstring> uri,
    jni::alias_ref<jstring> error) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  std::string s;
  switch (kind) {
    case 0:
      rec.kind = expo::sveltecore::DirectEventKind::ImageLoadStart;
      pushDirectEvent(rec);
      break;
    case 1:
      rec.kind = expo::sveltecore::DirectEventKind::ImageLoad;
      s = toStd(uri);
      pushDirectEvent(rec, &s);
      break;
    case 2:
      rec.kind = expo::sveltecore::DirectEventKind::ImageError;
      s = toStd(error);
      pushDirectEvent(rec, &s);
      break;
    case 3:
      rec.kind = expo::sveltecore::DirectEventKind::ImageLoadEnd;
      pushDirectEvent(rec);
      break;
    default: break;
  }
}

// Modal kinds (ViewEvents.MODAL_*): 0 requestClose, 1 show, 2 dismiss.
void modal(jni::alias_ref<jclass>, jint tag, jint kind) {
  if (!isDirectTag(tag)) return;
  static constexpr expo::sveltecore::DirectEventKind kKinds[3] = {
      expo::sveltecore::DirectEventKind::ModalRequestClose,
      expo::sveltecore::DirectEventKind::ModalShow,
      expo::sveltecore::DirectEventKind::ModalDismiss,
  };
  if (kind >= 0 && kind < 3) {
    expo::sveltecore::DirectEventRecord rec{};
    rec.kind = kKinds[kind];
    rec.tag = tag;
    pushDirectEvent(rec);
  }
}

void accessibilityAction(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> name) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::AccessibilityAction;
  rec.tag = tag;
  std::string s = toStd(name);
  pushDirectEvent(rec, &s);
}

void modalSize(jni::alias_ref<jclass>, jint tag, jfloat widthDp, jfloat heightDp) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::ModalSize;
  rec.tag = tag;
  rec.f[0] = widthDp;
  rec.f[1] = heightDp;
  pushDirectEvent(rec);
}

// Navigation events (`expo.modules.svelteengine.NavEvents`).
void navDismissed(jni::alias_ref<jclass>, jint tag) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavDismissed);
}
void navExited(jni::alias_ref<jclass>, jint tag) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavExited);
}
void navAppear(jni::alias_ref<jclass>, jint tag) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavAppear);
}
void navDisappear(jni::alias_ref<jclass>, jint tag) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavDisappear);
}
void navDetentChange(jni::alias_ref<jclass>, jint tag, jint index, jfloat fraction) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavDetentChange, index, fraction);
}
void navMetrics(jni::alias_ref<jclass>, jint tag, jfloat height, jfloat inset) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavMetrics, 0, height, inset);
}
void navCancel(jni::alias_ref<jclass>, jint tag) {
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavCancel);
}
void navSelect(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> key, jint index) {
  const std::string keyStr = toStd(key);
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavSelect, index, 0.f, 0.f, &keyStr);
}
void navPress(jni::alias_ref<jclass>, jint tag, jni::alias_ref<jstring> key, jint index) {
  const std::string keyStr = toStd(key);
  pushDirectNav(tag, expo::sveltecore::DirectEventKind::NavPress, index, 0.f, 0.f, &keyStr);
}

} // namespace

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

} // namespace expo::svelteengine
