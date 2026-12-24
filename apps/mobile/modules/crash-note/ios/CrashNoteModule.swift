import ExpoModulesCore
import Foundation

private let originalExceptionKey = "RCTTurboModuleOriginalException"
private let frameLimit = 40
private let reasonLimit = 4000

private var previousHandler: NSUncaughtExceptionHandler?
private var installed = false

private func keepException(_ exception: NSException) {
  let original = exception.userInfo?[originalExceptionKey] as? NSException
  let frames = (original ?? exception).callStackSymbols.prefix(frameLimit)
  let info = Bundle.main.infoDictionary
  let version = ProcessInfo.processInfo.operatingSystemVersion
  let note: [String: Any] = [
    "at": Int(Date().timeIntervalSince1970 * 1000),
    "name": exception.name.rawValue,
    "reason": String((exception.reason ?? "").prefix(reasonLimit)),
    "stack": frames.joined(separator: "\n"),
    "version": info?["CFBundleShortVersionString"] as? String ?? "",
    "build": info?["CFBundleVersion"] as? String ?? "",
    "osVersion": "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)",
  ]
  if let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
    let data = try? JSONSerialization.data(withJSONObject: note) {
    try? data.write(
      to: folder.appendingPathComponent("deepseekbot-last-exception.json"), options: .atomic)
  }
  previousHandler?(exception)
}

public final class CrashNoteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CrashNote")

    Function("install") {
      guard !installed else { return }
      installed = true
      previousHandler = NSGetUncaughtExceptionHandler()
      NSSetUncaughtExceptionHandler { keepException($0) }
    }
  }
}
