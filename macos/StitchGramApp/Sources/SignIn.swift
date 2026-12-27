import Foundation
import Observation

/// A sign-in to Telegram. The command line tool does the work and asks the questions, and this
/// object holds the current one. The app never sees the session, and it keeps no key or password.
@MainActor @Observable
final class SignIn {
  enum Purpose: Equatable {
    case setup, again(account: String), add(taken: [String])
  }
  enum Step: Equatable {
    case working(String)
    /// The service's own name for a new account. Only the app asks for it.
    case name
    case keys, qr(String), phone, code(inApp: Bool), password(hint: String?)
    case done(name: String?), failed(message: String, hint: String?)
  }

  private(set) var step = Step.working("Connecting…")
  private(set) var mistake: String?
  /// The question is answered and the next one has not come yet.
  private(set) var waiting = false
  let purpose: Purpose
  /// The account that signs in.
  private(set) var account: String?
  @ObservationIgnored private let program: StitchProgram?
  private(set) var usesPhone = false
  @ObservationIgnored private var name: String?
  @ObservationIgnored private var signedIn = false
  @ObservationIgnored private var process: Process?
  @ObservationIgnored private var input: FileHandle?

  init(_ purpose: Purpose, with program: StitchProgram? = Tool.program) {
    self.purpose = purpose
    self.program = program
    if case .again(let account) = purpose { self.account = account }
  }

  var isNew: Bool { if case .add = purpose { true } else { false } }
  private var arguments: [String] {
    (account.map { ["login", "--name", $0] } ?? ["setup"]) + ["--screen", "app"]
  }

  func start() {
    stop()
    mistake = nil
    waiting = false
    signedIn = false
    if isNew, account == nil {
      step = .name
      return
    }
    step = .working("Connecting…")
    guard let program else {
      step = .failed(message: Tool.missing.reason, hint: "Install StitchGram again.")
      return
    }
    let (input, output) = (Pipe(), Pipe())
    // A tool that has already ended must not end the app when it writes an answer.
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    let process: Process
    do {
      process = try program.process(arguments)
      process.standardInput = input
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      try process.run()
    } catch {
      step = .failed(message: "The StitchGram program did not start.", hint: error.localizedDescription)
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
      default: step = .failed(message: "The app and the StitchGram program have different versions.", hint: "Install the newest version of StitchGram.")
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
    default: step = .failed(message: "The sign-in ended before it was complete.", hint: "Nothing has changed. Try again.")
    }
  }

  // MARK: What the person says

  func answer(name: String) {
    guard case .add(let taken) = purpose, ServiceAccount.isName(name) else { return }
    if taken.contains(name) {
      mistake = "“\(name)” is already here."
    } else {
      account = name
      start()
    }
  }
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
