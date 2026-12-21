require 'json'

# The features an app turned on are compile conditions of this pod, so that an app that did not has no code of them in its binary (App Store Connect refuses a binary that uses an API without its usage text:
# for location, CoreLocation without NSLocationWhenInUseUsageDescription; for push, a warning about the remote-notification APIs without the aps-environment entitlement). The config plugin writes `"<key>": "true"` into Expo's ios/Podfile.properties.json for a capability that is on for iOS and
# takes the key away when it is off (`locationPodfileProperty` and `pushPodfileProperty` in src/capabilities.ts); each Swift file of such a feature is `#if <condition> ... #endif`, and a stub module stands in for it
# (ios/location/SvelteLocationModule.swift). The file is read when the pod is installed, so `pod install` (a prebuild does it) is what changes the build.
podfile_properties = begin
  JSON.parse(File.read(File.join(Pod::Config.instance.installation_root, 'Podfile.properties.json')))
rescue StandardError
  {}
end
compile_conditions = {
  'expoSvelte.location' => 'SVELTE_LOCATION',
  'expoSvelte.push' => 'SVELTE_PUSH',
}.select { |key, _| podfile_properties[key] == 'true' }.values

Pod::Spec.new do |s|
  s.name           = 'SvelteCore'
  s.version        = '0.1.0'
  s.summary        = 'The native code of Expo Svelte on iOS'
  s.description    = 'One pod for the native half of packages/expo-svelte on iOS: the C++20 Direct Svelte Engine core, UIKit mounting/CoreText bridge, Expo modules (fetch and Blob on URLSession, clipboard, safe-area insets, navigation restore, update store, blur view, capture sweep) and UIKit stack, header, sheet and tabs.'
  s.license        = 'MIT'
  s.author         = 'AlfayezDev'
  s.homepage       = 'https://github.com/AlfayezDev/svelte-native'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'React-Core'
  # Law 1: link the single shared Yoga pod rather than compiling a duplicate static Yoga archive.
  s.dependency 'Yoga'
  s.dependency 'React-jsi'

  s.source_files = 'ios/**/*.{h,m,mm,cpp,swift}', 'core/**/*.{h,cpp}'
  s.exclude_files = ['core/build-yoga-host.sh']
  # Objective-C++ and C++ headers stay out of the Swift module umbrella header (`SvelteCore-umbrella.h`);
  # only pure-Objective-C headers (such as `ios/direct/SvelteDirectBridge.h`) are imported by Swift.
  s.project_header_files = [
    'core/**/*.h',
    'ios/screens/**/*.h',
    'ios/direct/DirectEngineJsi.h',
    'ios/direct/IosHostMeasurer.h',
  ]
  s.requires_arc = true
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => (['$(inherited)'] + compile_conditions).join(' '),
    'HEADER_SEARCH_PATHS' => '"$(PODS_TARGET_SRCROOT)/core" "$(PODS_TARGET_SRCROOT)/ios/direct" "$(PODS_TARGET_SRCROOT)/ios/screens/Core"',
    'GCC_SYMBOLS_PRIVATE_EXTERN' => 'YES',
  }

  # React-RCTFabric, React-Fabric, folly and the C++20 language level (merged into the settings above).
  install_modules_dependencies(s)
end
