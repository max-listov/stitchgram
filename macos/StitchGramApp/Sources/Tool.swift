import Foundation

/// The StitchGram program on this Mac. It does what the running service cannot do to itself: accounts,
/// the owner key, the port, updates and saved connections. The app sees its questions and results, never a session.
enum Tool {
  /// Checks and the development app name their own program. Then nothing here touches the real service.
  static let invented = ProcessInfo.processInfo.environment["STITCHGRAM_PROGRAM"].map { URL(filePath: $0) }

  /// Every installation has its own configuration, so only the program that installed the service can manage it.
  static func find(_ agent: NSDictionary?, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> StitchProgram? {
    let installed = home.appending(path: ".local/bin/stitchgram").path
    guard let agent else { return program(installed) }
    let environment = agent["EnvironmentVariables"] as? [String: String]
    if let named = environment?["STITCHGRAM_PROGRAM"] {
      // The service looks for other programs there. The app itself has a shorter list.
      return program(named, environment: environment?.filter { $0.key == "PATH" } ?? [:])
    }
    // A service of an older version does not name its program.
    return (agent["ProgramArguments"] as? [String])?.first == installed ? program(installed) : nil
  }
  private static func program(_ path: String, environment: [String: String] = [:]) -> StitchProgram {
    StitchProgram(name: "StitchGram", command: [path], environment: environment)
  }

  /// nil: it is not on this Mac, or an older version set up the service.
  static var program: StitchProgram? {
    let found = invented.map { program($0.path) } ?? find(LocalService.isInstalled ? NSDictionary(contentsOf: LocalService.agent) : nil)
    return found.flatMap { $0.isInstalled ? $0 : nil }
  }

  /// Runs one command without questions and returns its result.
  static func run(_ arguments: [String], input: Data? = nil) async throws -> Data {
    guard let program else { throw missing }
    return try await program.run(arguments, input: input)
  }
  static let missing = AccessRefusal(reason: "The StitchGram program is not on this Mac.")
}
