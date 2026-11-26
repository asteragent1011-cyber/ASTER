// swift-tools-version:5.10
// ASTER Dictation: on-device speech-to-text for the composer microphone with
// NVIDIA Parakeet TDT 0.6B v2 (CC-BY-4.0) on the Apple Neural Engine through
// FluidAudio (Apache-2.0). Built by electron/build-dictation-helper.mjs into
// electron/resources/ASTER Dictation.app. macOS 14+ (FluidAudio's floor); the
// Apple Speech helper (ASTER Speech.app) keeps serving older systems.
import PackageDescription

let package = Package(
  name: "dictation-helper",
  platforms: [.macOS(.v14)],
  dependencies: [
    // Pinned exactly: model file names and decoder defaults are version-sensitive.
    .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.15.4"),
  ],
  targets: [
    .executableTarget(
      name: "dictation-helper",
      dependencies: [.product(name: "FluidAudio", package: "FluidAudio")]
    ),
  ]
)
