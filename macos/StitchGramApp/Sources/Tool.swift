import Foundation

/// The StitchGram program on this Mac. It does what the running service cannot do to itself: accounts,
/// the owner key, the port, updates and saved connections. The app sees its questions and results, never a session.
enum Tool {
  struct Place: Equatable {
    let program: URL
    /// The program of a checkout needs Bun, and launchd knows where it is.
    var path: String?
    /// The service runs from its source folder. Git updates it, not an installer.
    var isSource = false
  }

  /// Checks and the development app name their own program. Then nothing here touches the real service.
  static let invented = ProcessInfo.processInfo.environment["STITCHGRAM_PROGRAM"].map { URL(filePath: $0) }

  /// Every installation has its own configuration, so only the program that installed the service can manage it.
  static func find(_ agent: NSDictionary?, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Place? {
    let installed = home.appending(path: ".local/bin/stitchgram")
    guard let agent else { return Place(program: installed) }
    let first = (agent["ProgramArguments"] as? [String])?.first
    let environment = agent["EnvironmentVariables"] as? [String: String]
    if let program = environment?["STITCHGRAM_PROGRAM"] {
      return Place(program: URL(filePath: program), path: environment?["PATH"], isSource: program != first)
    }
    // A service of an older version does not name its program.
    return first == installed.path ? Place(program: installed) : nil
  }

  static var place: Place? {
    let found = invented.map { Place(program: $0) } ?? find(LocalService.isInstalled ? NSDictionary(contentsOf: LocalService.agent) : nil)
    return found.flatMap { FileManager.default.isExecutableFile(atPath: $0.program.path) ? $0 : nil }
  }

  static func process(_ place: Place, _ arguments: [String]) -> Process {
    let process = Process()
    process.executableURL = place.program
    process.arguments = arguments
    if let path = place.path { process.environment = ProcessInfo.processInfo.environment.merging(["PATH": path]) { $1 } }
    return process
  }

  /// Runs one command without questions and returns its result.
  static func run(_ arguments: [String], input: Data? = nil, at place: Place? = place) async throws -> Data {
    guard let place else { throw AccessRefusal(reason: "The StitchGram program is not on this Mac.") }
    // Files instead of pipes: an update closes this app, and the program must finish without a reader.
    let folder = FileManager.default.temporaryDirectory.appending(path: "stitchgram-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: folder) }
    let (output, errors) = (folder.appending(path: "output"), folder.appending(path: "errors"))
    for file in [output, errors] { try Data().write(to: file) }
    let process = process(place, arguments + ["--json"])
    process.standardOutput = try FileHandle(forWritingTo: output)
    process.standardError = try FileHandle(forWritingTo: errors)
    let source = Pipe()
    process.standardInput = input == nil ? FileHandle.nullDevice : source
    let status: Int32 = try await withCheckedThrowingContinuation { continuation in
      process.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
      do {
        try process.run()
        guard let input else { return }
        // A program that has already ended must not end the app.
        _ = fcntl(source.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        try? source.fileHandleForWriting.write(contentsOf: input)
        try? source.fileHandleForWriting.close()
      } catch {
        process.terminationHandler = nil
        continuation.resume(throwing: AccessRefusal(reason: "The StitchGram program did not start. \(error.localizedDescription)"))
      }
    }
    guard status == 0 else { throw AccessRefusal(reason: refusal(try Data(contentsOf: errors))) }
    return try Data(contentsOf: output)
  }

  private struct Refusal: Decodable {
    struct Details: Decodable { let message: String? }
    let details: Details?
    let hint: String?
    enum CodingKeys: String, CodingKey { case details, hint = "_hint" }
  }
  /// The program explains a refusal in JSON. Anything else is for its log and not for the owner.
  static func refusal(_ errors: Data) -> String {
    let text = String(decoding: errors, as: UTF8.self)
    if let start = text.firstIndex(of: "{"), let end = text.lastIndex(of: "}"), start < end,
       let refusal = try? JSONDecoder().decode(Refusal.self, from: Data(text[start...end].utf8)), let message = refusal.details?.message {
      return [message, refusal.hint].compactMap { $0 }.joined(separator: " ")
    }
    return "The StitchGram program ended without a result."
  }
}
