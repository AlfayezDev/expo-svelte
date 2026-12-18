cmake_minimum_required(VERSION 3.16)
project(svelteengine)

set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

include("${REACT_NATIVE_DIR}/ReactAndroid/cmake-utils/folly-flags.cmake")
add_compile_options(${folly_FLAGS})

find_package(ReactAndroid REQUIRED CONFIG)
find_package(fbjni REQUIRED CONFIG)

# -----------------------------------------------------------------------------
# Law 1: Private static standalone Yoga (19 .cpp files) compiled with hidden
# visibility so `YG_EXPORT` NEVER collides with `libreactnative.so` on Bionic!
# Never call `add_subdirectory(ReactCommon/yoga)` (forces Release/LTO/-Werror).
# -----------------------------------------------------------------------------
set(YOGA_ROOT "${REACT_NATIVE_DIR}/ReactCommon/yoga")
file(GLOB_RECURSE SVELTE_YOGA_SOURCES CONFIGURE_DEPENDS "${YOGA_ROOT}/yoga/*.cpp")
add_library(svelte_yoga STATIC ${SVELTE_YOGA_SOURCES})
target_include_directories(svelte_yoga PUBLIC "${YOGA_ROOT}")
target_compile_options(svelte_yoga PRIVATE
  -std=c++20
  -O2
  -fexceptions
  -fvisibility=hidden
  -fvisibility-inlines-hidden
  -fPIC
)

# Shared platform-neutral C++20 Direct Svelte Engine Core (0 RN/Folly/JSI/JNI headers).
set(SVELTE_CORE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../core")
add_library(svelte_core STATIC
  "${SVELTE_CORE_DIR}/DirectEngineCore.cpp"
  "${SVELTE_CORE_DIR}/DirectCoreCAPI.cpp"
)
target_include_directories(svelte_core PUBLIC "${SVELTE_CORE_DIR}" "${YOGA_ROOT}")
target_compile_options(svelte_core PRIVATE
  -std=c++20
  -O2
  -fexceptions
  -Wall
  -Wextra
  -fvisibility=hidden
  -fvisibility-inlines-hidden
  -fPIC
)
target_link_libraries(svelte_core PUBLIC svelte_yoga)

file(GLOB SVELTE_ENGINE_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/src/main/cpp/*.cpp")

add_library(svelteengine SHARED ${SVELTE_ENGINE_SOURCES})

# The thread boosts (BootBoost.kt, MountBoost.kt) need one syscall and nothing else, so they do not load with the engine.
add_library(svelteaffinity SHARED "${CMAKE_SOURCE_DIR}/src/main/boot/Affinity.cpp")
target_compile_options(svelteaffinity PRIVATE -O2 -Wall)

target_compile_options(svelteengine PRIVATE
  -std=c++20
  -O2
  -fexceptions
  -frtti
  -Wall
  -fstack-protector-all
  -DRN_FABRIC_ENABLED=1
  -DRN_SERIALIZABLE_STATE=1
  -DREACT_NATIVE_TARGET_VERSION=${REACT_NATIVE_TARGET_VERSION}
)

# Enforce all three Law 1 symbol-isolation flags: zero Yoga/Facebook symbols leak out of libsvelteengine.so.
target_link_options(svelteengine PRIVATE
  -Wl,--exclude-libs,ALL
  -Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/svelteengine.map
  -Wl,-Bsymbolic
)

# The prefab headers ship the Android platform sub-trees under react/renderer/**/platform/android
# but not on the include path (React Native's own CMake adds them per target), so add them here.
set(RN_RENDERER "${REACT_NATIVE_DIR}/ReactCommon/react/renderer")
target_include_directories(svelteengine PRIVATE
  "${CMAKE_SOURCE_DIR}/src/main/cpp"
  "${SVELTE_CORE_DIR}"
  "${YOGA_ROOT}"
  "${REACT_NATIVE_DIR}/ReactCommon"
  "${RN_RENDERER}/graphics/platform/android"
  "${RN_RENDERER}/components/view/platform/android"
  "${RN_RENDERER}/components/text/platform/android"
  "${RN_RENDERER}/components/scrollview/platform/android"
  "${RN_RENDERER}/components/textinput/platform/android"
  "${RN_RENDERER}/textlayoutmanager/platform/android"
  "${RN_RENDERER}/imagemanager/platform/android"
  "${REACT_NATIVE_DIR}/ReactCommon/react/utils/platform/android"
)

target_link_libraries(svelteengine
  svelte_core
  svelte_yoga
  log
  android
  ReactAndroid::reactnative
  ReactAndroid::jsi
  fbjni::fbjni
)
