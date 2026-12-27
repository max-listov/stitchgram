import AppKit
import CoreImage
import SwiftUI

/// Accounts, the program behind the app, and what the owner does with the service.
extension Checks {
  /// The questions come from the fixture program, which runs the real setup.
  @MainActor static func signIn() async {
    for id in ["12345", "1"] { expect(SignIn.isKeyID(id), "an api_id is a number") }
    for id in ["", "0", "12a", "12345678901"] { expect(!SignIn.isKeyID(id), "not an api_id: \(id)") }
    expect(SignIn.isKeyHash(String(repeating: "a1", count: 16)) && !SignIn.isKeyHash(String(repeating: "g", count: 32)), "an api_hash has 32 hexadecimal digits")

    let code = "tg://login?token=\(String(repeating: "Zm9v", count: 11))"
    let view = NSHostingView(rootView: QRCode(text: code))
    view.setFrameSize(view.fittingSize)
    if let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
      view.cacheDisplay(in: view.bounds, to: bitmap)
      let found = bitmap.cgImage.map { CIDetector(ofType: CIDetectorTypeQRCode, context: nil)?.features(in: CIImage(cgImage: $0)) ?? [] }
      expect((found?.first as? CIQRCodeFeature)?.messageString == code, "a phone reads the code with the mark on it")
    }

    let good = String(repeating: "a", count: 32)
    let signIn = SignIn(.setup)
    func reaches(_ what: String, _ matches: (SignIn.Step) -> Bool) async {
      for _ in 0..<200 where !(matches(signIn.step) && !signIn.waiting) { try? await Task.sleep(for: .milliseconds(25)) }
      expect(matches(signIn.step), "\(what), not \(signIn.step)")
    }
    signIn.start()
    await reaches("keys come first") { $0 == .keys }
    signIn.answer(keys: "12345", hash: String(repeating: "0", count: 32))
    await reaches("refused keys are asked for again") { $0 == .keys && signIn.mistake != nil }
    signIn.answer(keys: "12345", hash: good)
    await reaches("the code is the first way") { if case .qr = $0 { true } else { false } }
    signIn.use(phone: true)
    await reaches("a new sign-in starts") { $0 == .keys }
    signIn.answer(keys: "12345", hash: good)
    await reaches("the phone number is the other way") { $0 == .phone }
    signIn.answer("+15550100")
    await reaches("Telegram sends a code") { $0 == .code(inApp: true) }
    signIn.answer("00000")
    await reaches("a wrong code has a reason") { $0 == .code(inApp: true) && signIn.mistake != nil }
    signIn.answer("12345")
    await reaches("the password has a hint") { $0 == .password(hint: "the usual one") }
    expect(signIn.mistake == nil, "a corrected mistake disappears")
    signIn.answer("secret")
    await reaches("the service runs") { $0 == .done(name: "Emma Miller (@emmamiller_demo)") }

    let broken = SignIn(.setup, with: .init(name: "StitchGram", command: ["/usr/bin/false"]))
    broken.start()
    for _ in 0..<100 { if case .failed = broken.step { break }; try? await Task.sleep(for: .milliseconds(20)) }
    if case .failed = broken.step {} else { expect(false, "a program that ends early is a failure") }

    let new = SignIn(.add(taken: ["main", "work"]))
    new.start()
    expect(new.step == .name, "a new account needs a name first")
    new.answer(name: "work")
    expect(new.step == .name && new.mistake != nil, "a taken name is refused before Telegram")
    new.answer(name: "Bad Name")
    expect(new.step == .name && new.account == nil, "a wrong name starts nothing")
    new.answer(name: "travel")
    for _ in 0..<200 { if case .qr = new.step { break }; try? await Task.sleep(for: .milliseconds(25)) }
    if case .qr = new.step {} else { expect(false, "a new account reaches the code, not \(new.step)") }
    new.use(phone: true)
    for _ in 0..<200 where new.step != .phone { try? await Task.sleep(for: .milliseconds(25)) }
    expect(new.step == .phone && new.account == "travel", "the other way keeps the name")
    new.stop()
    expect(ServiceAccount.suggestion(taken: ["main"]) == "work" && ServiceAccount.suggestion(taken: ["main", "work", "personal", "account-2"]) == "account-3", "the suggested name is free")
  }

  /// Which program the app starts.
  static func tool() {
    let home = URL(filePath: "/home/tester")
    let installed = "/home/tester/.local/bin/stitchgram"
    func found(_ first: String, _ environment: [String: String] = [:]) -> StitchProgram? {
      Tool.find(["ProgramArguments": [first], "EnvironmentVariables": environment], home: home)
    }
    expect(AppIdentity.versionText(tree: true).contains("DEV") && AppIdentity.versionText(tree: false) == AppIdentity.version, "only a build of the tree is called DEV")
    expect(Tool.find(nil, home: home)?.command == [installed], "without a service the installed program sets it up")
    expect(found(installed)?.command == [installed], "an older installed service is managed")
    expect(found("/opt/launcher") == nil, "an older service of a checkout is not mistaken for the installed program")
    let named = found("/opt/launcher", ["STITCHGRAM_PROGRAM": installed, "PATH": "/opt/tools:/bin"])
    expect(named?.command == [installed] && named?.environment == ["PATH": "/opt/tools:/bin"], "a service behind its launcher names its program and its PATH")

    for good in ["http://127.0.0.1:3033", "https://example.com/base"] { expect(ConnectionSheet.url(good) != nil, "an address: \(good)") }
    for bad in ["", "example.com", "ftp://example.com", "https://user@example.com", "https://example.com?key=1", "https://"] { expect(ConnectionSheet.url(bad) == nil, "not an address: \(bad)") }
    expect(ConnectionSheet.isOpen(URL(string: "http://192.0.2.4")!) && !ConnectionSheet.isOpen(URL(string: "http://127.0.0.1:1")!) && !ConnectionSheet.isOpen(URL(string: "https://example.com")!), "only plain HTTP outside this Mac is open")
  }

  /// The commands of the owner, played by the fixture program.
  @MainActor static func management(_ store: ServiceStore, _ owner: StitchCheckOwner) async throws {
    expect(store.managesAccounts && !store.needsSetup, "the service of the fixture is managed")
    owner.agrees = false
    let asked = owner.asked.count
    expect(await cancelled { try await store.signOut("work") }, "without the owner nobody signs out")
    expect(await cancelled { _ = try await store.replaceOwnerKey() }, "without the owner the key stays")
    expect(await cancelled { _ = try await store.changePort(to: 4_000) }, "without the owner the port stays")
    expect(await cancelled { _ = try await store.installUpdate() }, "without the owner nothing is installed")
    expect(await cancelled { try await store.uninstall(signingOut: true) }, "without the owner nothing is removed")
    expect(owner.asked.count == asked + 5, "each of them asks")
    owner.agrees = true
    try await store.signOut("work")
    expect(try await store.replaceOwnerKey() == ["agent"] , "the other connections with the old key are named")
    expect(try await store.changePort(to: 4_000) == ["agent"], "the other connections with the old port are named")
    do { _ = try await store.changePort(to: 4_999); expect(false, "a used port is refused") } catch {
      expect((error as? StitchProgram.Refusal)?.reason.contains("4999") == true, "the reason comes from the program")
    }
    expect(try await store.checkForUpdate().action == "available", "a check only looks")
    expect(try await store.installUpdate().action == "updated", "an update is installed")
    let service = store.localService
    expect(service?.condition == .running && service?.statusFailure == nil && !store.isSilenceExpected, "afterwards the program says that the service runs: \(service?.statusFailure ?? "")")

    guard let local = store.profile else { return expect(false, "a connection is open") }
    do { try await store.save("copy", url: local.url, token: "wrong"); expect(false, "a wrong key is not saved") } catch {
      expect((error as? AccessRefusal)?.reason.contains("key") == true && Profile.load().count == 1, "a wrong key has a reason and no file")
    }
    do { try await store.save("copy", url: URL(string: "http://127.0.0.1:9")!, token: local.token); expect(false, "a silent address is not saved") } catch {
      expect(Profile.load().count == 1, "a silent address has no file")
    }
    try await store.save("copy", url: local.url, token: local.token)
    for _ in 0..<100 where store.profile?.name != "copy" || !store.connected { try await Task.sleep(for: .milliseconds(50)) }
    expect(store.profile?.name == "copy" && store.connected, "a new connection opens at once")
    if let copy = store.profile { try await store.forget(copy) }
    for _ in 0..<100 where store.profile?.name != "local" || !store.connected { try await Task.sleep(for: .milliseconds(50)) }
    expect(store.profiles.map(\.name) == ["local"] && store.connected, "a removed connection gives way to this Mac")
  }

  /// A second account has its own keys, people and chats.
  @MainActor static func accounts(_ store: ServiceStore) async throws {
    let accounts = store.overview?.accounts ?? []
    expect(accounts.map(\.account) == ["main", "work", "travel"] && accounts[1].isConnected, "every account has its state")
    expect(accounts[2].needsSignIn && accounts[2].status == "Signed out by Telegram", "a signed-out account says so")
    let main = store.access
    store.choose("travel")
    await store.loadAccess()
    expect(store.account == "main", "an account that does not answer has no page")
    store.choose("work")
    await store.loadAccess()
    guard store.account == "work", let access = store.access else { return expect(false, "the page of the second account opens") }
    expect(access.recipients.map(\.id) != main?.recipients.map(\.id), "the people are its own")
    expect(store.requests.count == 1, "requests of every account stay visible")
    expect(access.keys.filter { store.shows($0.account, in: "work") }.map(\.name) == ["Launch notes"], "it shows only its keys")
    expect(access.keys.filter { store.shows($0.account, in: "main") }.allSatisfy { $0.name != "Launch notes" }, "the main account does not show them")
    expect(store.shows("999", in: "main") && !store.shows("999", in: "work"), "a key of a forgotten account stays visible")
    guard let chat = try await store.peers("Launch", of: "work").first else { return expect(false, "its chats are found") }
    expect(try await store.peers("Launch", of: "main").isEmpty, "the main account does not have this chat")
    expect(try await store.issue(API.KeysIssueInput(name: "Work reader", chats: [.string(chat.id)], writing: .deny), for: "work").hasPrefix("tgk_"), "a key for its chat is made")
    guard let key = store.access?.keys.first(where: { $0.name == "Work reader" }) else { return expect(false, "the new key is in the list") }
    expect(store.name(of: key.account) == "work", "the key belongs to the second account")
    do { _ = try await store.issue(API.KeysIssueInput(name: "Stray", chats: [.string(chat.id)], writing: .deny), for: "main"); expect(false, "the main account cannot open it") } catch {
      expect(store.access?.keys.contains { $0.name == "Stray" } == false, "no key opens a chat of another account")
    }
    store.choose("main")
    await store.loadAccess()
    try await store.update(API.KeysUpdateInput(id: key.id, chats: [.string(chat.id)], maxReads: .some(5)))
    expect(store.access?.keys.first { $0.id == key.id }?.maxReads == 5, "a key changes on its own account, whatever page is open")
    try await store.revoke(key)
  }
}
