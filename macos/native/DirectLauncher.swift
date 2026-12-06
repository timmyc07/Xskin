import AppKit
import AVFoundation
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

private let officialBundleID = "com.openai.codex"
private let managedBundleID = "com.xskin.codex-launcher"
private let managedApp = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Codex (Xskin).app")
private let stateFolder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/CodexDreamSkinStudio")

private func tileURL(_ tile: [String: Any]) -> URL? {
  guard let data = tile["tile-data"] as? [String: Any], let file = data["file-data"] as? [String: Any],
    let value = file["_CFURLString"] as? String else { return nil }
  return (value.hasPrefix("file:") ? URL(string: value) : URL(fileURLWithPath: value))?.standardizedFileURL
}

private func officialDockTile(_ tile: [String: Any], app: URL) -> Bool {
  let data = tile["tile-data"] as? [String: Any]
  return tileURL(tile) == app.standardizedFileURL || data?["bundle-identifier"] as? String == officialBundleID
}

private func replacingURL(_ tile: [String: Any], with url: URL) -> [String: Any] {
  var result = tile
  var data = result["tile-data"] as? [String: Any] ?? [:]
  // Dock can prefer the old bookmark and bundle identity over the displayed URL.
  for key in ["book", "file-mod-date", "parent-mod-date"] { data.removeValue(forKey: key) }
  data["bundle-identifier"] = managedBundleID
  data["file-data"] = ["_CFURLString": url.absoluteString, "_CFURLStringType": 15]
  data["file-label"] = "Codex (Xskin)"
  result["tile-data"] = data
  result["tile-type"] = "file-tile"
  return result
}

private func managedTileIsCurrent(_ tile: [String: Any]) -> Bool {
  guard tileURL(tile) == managedApp.standardizedFileURL,
    let data = tile["tile-data"] as? [String: Any], data["bundle-identifier"] as? String == managedBundleID else { return false }
  guard let bookmark = data["book"] else { return true }
  guard let bookmark = bookmark as? Data else { return false }
  var stale = false
  let resolved = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI, .withoutMounting], relativeTo: nil, bookmarkDataIsStale: &stale)
  return !stale && resolved?.standardizedFileURL == managedApp.standardizedFileURL
}

private func installEntry(official: URL) throws {
  let manager = FileManager.default
  if manager.fileExists(atPath: managedApp.path) {
    guard Bundle(url: managedApp)?.bundleIdentifier == managedBundleID,
      Bundle(url: managedApp)?.object(forInfoDictionaryKey: "CFBundleExecutable") as? String == "CodexLauncher",
      Bundle(url: managedApp)?.object(forInfoDictionaryKey: "XskinCodexBundlePath") as? String != nil else { throw CocoaError(.fileWriteFileExists) }
  }
  let temporary = managedApp.deletingLastPathComponent().appendingPathComponent(".xskin-entry-\(UUID().uuidString).app")
  try manager.createDirectory(at: temporary.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
  defer { try? manager.removeItem(at: temporary) }
  try manager.copyItem(at: URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL, to: temporary.appendingPathComponent("Contents/MacOS/CodexLauncher"))
  var info: [String: Any] = ["CFBundleIdentifier": managedBundleID, "CFBundleName": "Codex (Xskin)", "CFBundleDisplayName": "Codex (Xskin)", "CFBundleExecutable": "CodexLauncher", "CFBundlePackageType": "APPL", "LSUIElement": true, "LSMinimumSystemVersion": "13.0", "XskinCodexBundlePath": official.standardizedFileURL.path]
  if let icon = Bundle(url: official)?.object(forInfoDictionaryKey: "CFBundleIconFile") as? String,
    !icon.contains("/"), !icon.contains("..") {
    let name = icon.hasSuffix(".icns") ? icon : icon + ".icns"
    let resources = temporary.appendingPathComponent("Contents/Resources")
    try manager.createDirectory(at: resources, withIntermediateDirectories: true)
    try manager.copyItem(at: official.appendingPathComponent("Contents/Resources/\(name)"), to: resources.appendingPathComponent(name))
    info["CFBundleIconFile"] = name
  }
  try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: temporary.appendingPathComponent("Contents/Info.plist"))
  let sign = Process()
  sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
  sign.arguments = ["--force", "--sign", "-", "--timestamp=none", temporary.path]
  sign.standardOutput = FileHandle.nullDevice
  sign.standardError = FileHandle.nullDevice
  try sign.run(); sign.waitUntilExit()
  guard sign.terminationStatus == 0 else { throw CocoaError(.executableNotLoadable) }
  if manager.fileExists(atPath: managedApp.path) { _ = try manager.replaceItemAt(managedApp, withItemAt: temporary) }
  else { try manager.moveItem(at: temporary, to: managedApp) }
}

private func configureDock(official: URL?, restore: Bool) throws {
  let domain = "com.apple.dock" as CFString
  let key = "persistent-apps" as CFString
  guard var tiles = CFPreferencesCopyAppValue(key, domain) as? [[String: Any]] else { throw CocoaError(.fileReadCorruptFile) }
  let backup = stateFolder.appendingPathComponent("direct-launch-dock.plist")
  var originals: [[String: Any]] = []
  if restore {
    guard FileManager.default.fileExists(atPath: backup.path) else { return }
    guard let saved = try PropertyListSerialization.propertyList(from: Data(contentsOf: backup), format: nil) as? [[String: Any]] else { throw CocoaError(.fileReadCorruptFile) }
    originals = saved
    for record in originals {
      guard let guid = record["GUID"] as? Int,
        let index = tiles.firstIndex(where: { ($0["GUID"] as? Int) == guid && tileURL($0) == managedApp.standardizedFileURL }) else { continue }
      if let original = record["original"] as? [String: Any] { tiles[index] = original }
      else { tiles.remove(at: index) }
    }
  } else {
    guard let official else { throw CocoaError(.fileReadInvalidFileName) }
    if let index = tiles.firstIndex(where: { tileURL($0) == managedApp.standardizedFileURL }) {
      if managedTileIsCurrent(tiles[index]) { return }
      tiles[index] = replacingURL(tiles[index], with: managedApp)
    } else {
      for index in tiles.indices where officialDockTile(tiles[index], app: official) {
        let guid = tiles[index]["GUID"] as? Int ?? Int.random(in: 1...Int(Int32.max))
        originals.append(["GUID": guid, "original": tiles[index]])
        tiles[index] = replacingURL(tiles[index], with: managedApp)
        tiles[index]["GUID"] = guid
      }
      if originals.isEmpty {
        let guid = Int.random(in: 1...Int(Int32.max))
        originals.append(["GUID": guid])
        tiles.append(replacingURL(["GUID": guid], with: managedApp))
      }
      try FileManager.default.createDirectory(at: stateFolder, withIntermediateDirectories: true)
      try PropertyListSerialization.data(fromPropertyList: originals, format: .binary, options: 0).write(to: backup, options: .atomic)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: backup.path)
    }
  }
  CFPreferencesSetAppValue(key, tiles as CFArray, domain)
  guard CFPreferencesAppSynchronize(domain) else { throw CocoaError(.fileWriteUnknown) }
  if restore { try FileManager.default.removeItem(at: backup) }
  let restart = Process()
  restart.executableURL = URL(fileURLWithPath: "/usr/bin/killall")
  restart.arguments = ["Dock"]
  restart.standardOutput = FileHandle.nullDevice
  restart.standardError = FileHandle.nullDevice
  try restart.run(); restart.waitUntilExit()
}

private struct LaunchArtwork: Sendable {
  let image: CGImage
  let maskOpacity: CGFloat

  static func read(from theme: URL) -> LaunchArtwork? {
    let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]
    let manifest = theme.appendingPathComponent("theme.json")
    guard let manifestValues = try? manifest.resourceValues(forKeys: keys),
      manifestValues.isRegularFile == true, manifestValues.isSymbolicLink == false,
      (manifestValues.fileSize ?? 0) <= 1_048_576,
      let json = try? JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as? [String: Any],
      let name = json["image"] as? String, !name.isEmpty, !name.hasPrefix("."),
      !name.contains("/"), !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
      json["video"] == nil || name.hasPrefix("background-video-poster-") else { return nil }
    let fileName: String
    if json["video"] == nil {
      let digest = SHA256.hash(data: Data(name.utf8)).map { String(format: "%02x", $0) }.joined()
      fileName = "startup-preview-\(digest).jpg"
    } else { fileName = name }
    let file = theme.appendingPathComponent(fileName)
    guard let values = try? file.resourceValues(forKeys: keys),
      values.isRegularFile == true, values.isSymbolicLink == false, (values.fileSize ?? 0) <= 16_777_216,
      let image = readThumbnail(file) else { return nil }
    let opacity = (json["maskOpacity"] as? CGFloat) ?? 0.62
    return LaunchArtwork(image: image, maskOpacity: min(1, max(0, opacity)))
  }
}

private func readThumbnail(_ file: URL) -> CGImage? {
  guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
  return CGImageSourceCreateThumbnailAtIndex(source, 0, [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: 1440,
    kCGImageSourceShouldCacheImmediately: true,
  ] as CFDictionary)
}

private func writeJPEG(_ image: CGImage, to output: URL) throws {
  guard let jpeg = CGImageDestinationCreateWithURL(output as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
    throw CocoaError(.fileWriteUnknown)
  }
  CGImageDestinationAddImage(jpeg, image, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
  guard CGImageDestinationFinalize(jpeg) else { throw CocoaError(.fileWriteUnknown) }
}

@MainActor
private final class StartupPanel {
  private var panel: NSPanel?
  private var timeout: DispatchWorkItem?
  private var fadeUntil: ContinuousClock.Instant?
  private var finished = false
  private let log: FileHandle
  private let requestedAt: Int64

  init(log: FileHandle, requestedAt: Int64) {
    self.log = log
    self.requestedAt = requestedAt
  }

  func show() {
    guard timeout == nil, !finished else { return }
    let deadline = DispatchWorkItem { [weak self] in self?.dismiss(animated: false) }
    timeout = deadline
    DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: deadline)
    let theme = stateFolder.appendingPathComponent("theme", isDirectory: true)
    Task { [weak self] in
      let art = await Task.detached(priority: .userInitiated) { LaunchArtwork.read(from: theme) }.value
      if let art { self?.present(art) }
    }
  }

  private func present(_ artwork: LaunchArtwork) {
    guard !finished, let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main else { return }
    let visible = screen.visibleFrame
    let width = min(680, visible.width * 0.8)
    let height = min(width * 0.625, visible.height * 0.8)
    let frame = NSRect(x: visible.midX - width / 2, y: visible.midY - height / 2, width: width, height: height)
    let window = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.ignoresMouseEvents = true
    window.hidesOnDeactivate = false
    window.isOpaque = false
    window.backgroundColor = .clear
    window.level = .floating
    window.hasShadow = true
    let artworkView = NSView(frame: NSRect(origin: .zero, size: frame.size))
    artworkView.wantsLayer = true
    artworkView.layer?.cornerRadius = 14
    artworkView.layer?.masksToBounds = true
    let image = CALayer()
    image.frame = artworkView.bounds
    image.contents = artwork.image
    image.contentsGravity = .resizeAspectFill
    artworkView.layer?.addSublayer(image)
    let mask = CALayer()
    mask.frame = artworkView.bounds
    mask.backgroundColor = NSColor(white: 0, alpha: artwork.maskOpacity).cgColor
    artworkView.layer?.addSublayer(mask)
    window.contentView = artworkView
    let reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    window.alphaValue = reducedMotion ? 1 : 0
    window.orderFrontRegardless()
    panel = window
    log.write(Data("startupArtworkRequestedAtMs=\(requestedAt)\nstartupArtworkPresentedAtMs=\(epochMilliseconds())\n".utf8))
    if !reducedMotion {
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.24
        window.animator().alphaValue = 1
      }
    }
  }

  func dismiss(animated: Bool) {
    finished = true
    timeout?.cancel()
    guard let window = panel else { return }
    panel = nil
    if animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      fadeUntil = .now + .milliseconds(160)
      NSAnimationContext.runAnimationGroup({ context in
        context.duration = 0.16
        window.animator().alphaValue = 0
      }, completionHandler: { window.orderOut(nil) })
    } else {
      window.orderOut(nil)
    }
  }

  func finishFade() async {
    if let fadeUntil { try? await Task.sleep(until: fadeUntil, clock: .continuous) }
  }
}

private func epochMilliseconds() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

@main
@MainActor
private struct DirectLauncher {
  private static func showFailure() {
    NSApplication.shared.setActivationPolicy(.accessory)
    let language = XskinLanguage(rawValue: UserDefaults(suiteName: "com.xskin.studio")?.string(forKey: "xskin.language") ?? "en") ?? .english
    let alert = NSAlert()
    alert.messageText = "Xskin"
    alert.informativeText = XskinLocalization.text(.launchFailed, language: language)
    alert.runModal()
  }

  static func main() async {
    do { try await run() }
    catch {
      if CommandLine.arguments.count == 1 { showFailure() }
      else { FileHandle.standardError.write(Data("Xskin could not configure direct launch.\n".utf8)) }
      exit(1)
    }
  }

  private static func run() async throws {
    let args = Array(CommandLine.arguments.dropFirst())
    if args.count == 3, args[0] == "--write-video-poster" {
      let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
      guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw CocoaError(.fileReadCorruptFile) }
      let start = try await track.load(.timeRange).start
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 1440, height: 1440)
      generator.requestedTimeToleranceBefore = .zero
      generator.requestedTimeToleranceAfter = .zero
      let frame = try await generator.image(at: start).image
      try writeJPEG(frame, to: URL(fileURLWithPath: args[2]))
      return
    }
    if args.count == 3, args[0] == "--write-image-preview" {
      guard let image = readThumbnail(URL(fileURLWithPath: args[1])) else { throw CocoaError(.fileReadCorruptFile) }
      try writeJPEG(image, to: URL(fileURLWithPath: args[2]))
      return
    }
    if args == ["--dock-linked"] {
      let tiles = CFPreferencesCopyAppValue("persistent-apps" as CFString, "com.apple.dock" as CFString) as? [[String: Any]] ?? []
      guard Bundle(url: managedApp)?.bundleIdentifier == managedBundleID, tiles.contains(where: managedTileIsCurrent) else {
        throw CocoaError(.fileNoSuchFile)
      }
      return
    }
    if args == ["--self-check"] {
      let original: [String: Any] = ["GUID": 7, "tile-type": "file-tile", "tile-data": ["file-data": ["_CFURLString": "file:///Applications/ChatGPT.app/", "_CFURLStringType": 15], "book": Data([1, 2, 3]), "bundle-identifier": "com.openai.codex", "file-mod-date": 1, "parent-mod-date": 2, "keep": true]]
      assert(tileURL(original)?.path == "/Applications/ChatGPT.app")
      assert(officialDockTile(original, app: URL(fileURLWithPath: "/Applications/Codex.app")))
      let changed = replacingURL(original, with: managedApp)
      assert(changed["GUID"] as? Int == 7)
      assert((changed["tile-data"] as? [String: Any])?["keep"] as? Bool == true)
      assert(tileURL(changed) == managedApp.standardizedFileURL)
      let changedData = changed["tile-data"] as! [String: Any]
      assert(changedData["book"] == nil && changedData["file-mod-date"] == nil && changedData["parent-mod-date"] == nil)
      assert(changedData["bundle-identifier"] as? String == managedBundleID)
      assert(managedTileIsCurrent(changed))
      var stale = changed
      var staleData = changedData
      staleData["bundle-identifier"] = "com.openai.codex"
      stale["tile-data"] = staleData
      assert(!managedTileIsCurrent(stale))
      staleData["bundle-identifier"] = managedBundleID
      staleData["book"] = try FileManager.default.temporaryDirectory.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
      stale["tile-data"] = staleData
      assert(!managedTileIsCurrent(stale))
      staleData["book"] = Data([1, 2, 3])
      stale["tile-data"] = staleData
      assert(!managedTileIsCurrent(stale))
      assert(managedTileIsCurrent(replacingURL(stale, with: managedApp)))
      print("PASS: Dock replacements clear stale launch bookmarks and identities, retain ordering, and repair existing entries.")
      return
    }
    if args.count == 2, ["--install", "--link-dock"].contains(args[0]) {
      let official = URL(fileURLWithPath: args[1]).standardizedFileURL
      guard Bundle(url: official)?.bundleIdentifier == officialBundleID else { throw CocoaError(.fileReadCorruptFile) }
      if args[0] == "--install" { try installEntry(official: official) }
      else { try configureDock(official: official, restore: false) }
      let data = try JSONSerialization.data(withJSONObject: ["appPath": managedApp.path])
      print(String(decoding: data, as: UTF8.self))
      return
    }
    if args == ["--unlink-dock"] { try configureDock(official: nil, restore: true); return }
    if args == ["--uninstall"] {
      guard FileManager.default.fileExists(atPath: managedApp.path) else { return }
      guard Bundle(url: managedApp)?.bundleIdentifier == managedBundleID,
        Bundle(url: managedApp)?.object(forInfoDictionaryKey: "CFBundleExecutable") as? String == "CodexLauncher",
        Bundle(url: managedApp)?.object(forInfoDictionaryKey: "XskinCodexBundlePath") as? String != nil else { return }
      try FileManager.default.removeItem(at: managedApp)
      return
    }
    guard args.isEmpty else { throw CocoaError(.validationMissingMandatoryProperty) }
    NSApplication.shared.setActivationPolicy(.accessory)
    guard let targetPath = Bundle.main.object(forInfoDictionaryKey: "XskinCodexBundlePath") as? String, targetPath.hasPrefix("/") else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let target = URL(fileURLWithPath: targetPath).standardizedFileURL
    let runtime = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".codex/codex-dream-skin-studio")
    let script = runtime.appendingPathComponent("scripts/direct-launch-macos.sh")
    guard FileManager.default.isExecutableFile(atPath: script.path) else { throw CocoaError(.executableNotLoadable) }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/bash")
    process.arguments = [script.path]
    var environment = ProcessInfo.processInfo.environment
    environment["CODEX_APP_BUNDLE"] = target.path
    environment["XSKIN_SHOW_STARTUP_ART"] = "1"
    let requestedAt = epochMilliseconds()
    environment["XSKIN_STARTUP_REQUESTED_AT_MS"] = String(requestedAt)
    process.environment = environment
    try FileManager.default.createDirectory(at: stateFolder, withIntermediateDirectories: true)
    let log = stateFolder.appendingPathComponent("direct-launch.log")
    if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
    let output = try FileHandle(forWritingTo: log)
    try output.seekToEnd()
    defer { try? output.close() }
    let pipe = Pipe()
    let art = StartupPanel(log: output, requestedAt: requestedAt)
    process.standardOutput = pipe
    process.standardError = output
    defer { art.dismiss(animated: false) }
    try process.run()
    for try await line in pipe.fileHandleForReading.bytes.lines {
      output.write(Data((line + "\n").utf8))
      switch line {
      case "XSKIN_STARTUP_SHOW": art.show()
      case "XSKIN_STARTUP_READY":
        output.write(Data("startupRendererReadyAtMs=\(epochMilliseconds())\n".utf8))
        art.dismiss(animated: true)
      default: break
      }
    }
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw CocoaError(.executableNotLoadable) }
    await art.finishFade()
  }
}
