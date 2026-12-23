import Foundation
import Observation

/// A sign-in to Telegram. The command line tool does the work and asks the questions, and this
/// object holds the current one. The app never sees the session, and it keeps no key or password.
@MainActor @Observable
final class SignIn {
  enum Purpose: Equatable {
    case setup, again(account: String)
    var arguments: [String] {
      switch self {
      case .setup: ["setup", "--screen", "app"]
      case .again(let account): ["login", "--name", account, "--screen", "app"]
      }
    }
  }
  enum Step: Equatable {
    case working(String)
    case keys, qr(String), phone, code(inApp: Bool), password(hint: String?)
    case done(name: String?), failed(message: String, hint: String?)
  }

  private(set) var step = Step.working("Connecting…")
  private(set) var mistake: String?
  /// The question is answered and the next one has not come yet.
  private(set) var waiting = false
  let purpose: Purpose
  @ObservationIgnored private let program: URL
  private(set) var usesPhone = false
  @ObservationIgnored private var name: String?
  @ObservationIgnored private var signedIn = false
  @ObservationIgnored private var process: Process?
  @ObservationIgnored private var input: FileHandle?

  init(_ purpose: Purpose, program: URL = SignIn.program) {
    self.purpose = purpose
    self.program = program
  }

  // MARK: The command line tool

  static let program: URL = {
    if let path = ProcessInfo.processInfo.environment["STITCHGRAM_PROGRAM"] { return URL(filePath: path) }
    return FileManager.default.homeDirectoryForCurrentUser.appending(path: ".local/bin/stitchgram")
  }()

  /// A service that runs from a checkout has its own configuration. Only its folder can sign it in.
  static var isPossible: Bool {
    guard FileManager.default.isExecutableFile(atPath: program.path) else { return false }
    return !LocalService.isInstalled || LocalService.program == program.path
  }

  func start() {
    stop()
    step = .working("Connecting…")
    mistake = nil
    waiting = false
    signedIn = false
    let process = Process()
    let (input, output) = (Pipe(), Pipe())
    process.executableURL = program
    process.arguments = purpose.arguments
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    // A tool that has already ended must not end the app when it writes an answer.
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    do { try process.run() } catch {
      step = .failed(message: "The StitchGram command line tool did not start.", hint: error.localizedDescription)
      return
    }
    self.process = process
    self.input = input.fileHandleForWriting
    let lines = output.fileHandleForReading
    Task { [weak self] in
      do { for try await line in lines.bytes.lines { self?.receive(line, from: process) } } catch {}
      self?.ended(process)
    }
  }

  /// Closes the conversation. The tool ends the questions itself and starts a stopped service again.
  func stop() {
    try? input?.close()
    input = nil
    process = nil
  }

  // MARK: What the tool says

  private struct Line: Decodable {
    let ask, show, hint, url, about, name, message: String?
    let refused, inApp: Bool?
  }

  private func receive(_ text: String, from source: Process) {
    guard source === process else { return }
    receive(text)
  }

  func receive(_ text: String) {
    guard let line = try? JSONDecoder().decode(Line.self, from: Data(text.utf8)) else { return }
    if let question = line.ask {
      waiting = false
      switch question {
      case "keys":
        if line.refused == true { mistake = "Telegram did not accept these values. Copy both again." }
        step = .keys
      case "method": if usesPhone { step = .phone } else { answer("") }
      case "phone": step = .phone
      case "code": step = .code(inApp: line.inApp == true)
      case "password": step = .password(hint: line.hint)
      default: step = .failed(message: "The app and the command line tool have different versions.", hint: "Run “stitchgram setup” in Terminal.")
      }
      return
    }
    switch line.show {
    case "qr":
      waiting = false
      if let url = line.url { step = .qr(url) }
    case "scanned": step = .working("Signing in…")
    case "mistake": mistake = line.about.flatMap { Self.mistakes[$0] }
    case "signed-in":
      name = line.name
      signedIn = true
      step = .working("Starting the service…")
    case "pausing": step = .working("Pausing the service…")
    case "starting": step = .working("Starting the service…")
    case "running": step = .done(name: name)
    case "failed": step = .failed(message: line.message ?? "The sign-in failed.", hint: line.hint)
    default: break
    }
  }

  private static let mistakes = [
    "code": "That code is not right. Try again.",
    "code-expired": "That code is no longer valid. Enter your number again.",
    "phone": "Telegram does not know this number.",
    "password": "That password is not right. Try again.",
  ]

  private func ended(_ source: Process) {
    guard source === process else { return }
    stop()
    source.waitUntilExit()
    switch step {
    case .done, .failed: break
    case _ where signedIn && source.terminationStatus == 0: step = .done(name: name)
    default: step = .failed(message: "The sign-in ended before it was complete.", hint: "Run “stitchgram setup” in Terminal to see the reason.")
    }
  }

  // MARK: What the person says

  func answer(keys id: String, hash: String) { send(["apiId": id, "apiHash": hash]) }
  func answer(_ text: String) { send(text) }

  private func send(_ value: some Encodable) {
    guard let data = try? JSONEncoder().encode(value) else { return }
    waiting = true
    mistake = nil
    try? input?.write(contentsOf: data + Data("\n".utf8))
  }

  /// Telegram has no way back from a started sign-in, so the other way needs a new one.
  func use(phone: Bool) {
    usesPhone = phone
    start()
  }

  nonisolated static func isKeyID(_ text: String) -> Bool { text.wholeMatch(of: /[1-9][0-9]{0,9}/) != nil }
  nonisolated static func isKeyHash(_ text: String) -> Bool { text.wholeMatch(of: /[0-9a-fA-F]{32}/) != nil }
}
