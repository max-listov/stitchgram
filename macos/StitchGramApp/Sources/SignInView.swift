import SwiftUI

struct SignInView: View {
  static let size = CGSize(width: 440, height: 580)
  let signIn: SignIn
  let close: () -> Void
  let openAccess: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      switch signIn.step {
      case .working(let text): working(text)
      case .name: NameStep(signIn: signIn)
      case .keys: KeysStep(signIn: signIn)
      case .qr(let url): qr(url)
      case .phone:
        AnswerStep(signIn: signIn, symbol: "iphone", title: "Your phone number",
                   detail: "Telegram sends a code to it.", prompt: "+1 555 010 0100", kind: .phone)
      case .code(let inApp):
        AnswerStep(signIn: signIn, symbol: "message", title: "Enter the code",
                   detail: inApp ? "Telegram sent it to the app on your other devices." : "Telegram sent it to your phone.",
                   prompt: "Code", kind: .code)
      case .password(let hint):
        AnswerStep(signIn: signIn, symbol: "lock", title: "Your Telegram password",
                   detail: "Your account has two-step verification." + (hint.map { " Hint: \($0)" } ?? ""),
                   prompt: "Password", kind: .password)
      case .done(let name): done(name)
      case .failed(let message, let hint): failed(message, hint)
      }
    }
    .padding(.horizontal, 40).padding(.top, 44).padding(.bottom, 28)
    .frame(width: Self.size.width, height: Self.size.height)
  }

  private func working(_ text: String) -> some View {
    VStack(spacing: 16) {
      ProgressView().controlSize(.large)
      Text(text).foregroundStyle(.secondary)
    }
    .frame(maxHeight: .infinity)
  }

  private func qr(_ url: String) -> some View {
    VStack(spacing: 0) {
      Heading(title: signIn.isNew ? "Add “\(signIn.account ?? "")”" : "Sign in to Telegram", detail: "Scan this code with your phone.")
      Spacer(minLength: 16)
      QRCode(text: url)
      Spacer(minLength: 16)
      Steps(signIn.isNew
        ? ["Open **Telegram** on your phone and switch to the account that you add", "Go to **Settings → Devices**", "Tap **Link Desktop Device**"]
        : ["Open **Telegram** on your phone", "Go to **Settings → Devices**", "Tap **Link Desktop Device**"])
      Spacer(minLength: 16)
      Button("Use Phone Number Instead") { signIn.use(phone: true) }.buttonStyle(.link)
    }
  }

  private func done(_ name: String?) -> some View {
    VStack(spacing: 0) {
      Spacer()
      Mark(symbol: "checkmark", tint: .green)
      Heading(title: signIn.isNew ? "The account is added" : "StitchGram is ready", detail: name.map { "Signed in as \($0)." } ?? "Telegram is connected.").padding(.top, 18)
      Text(signIn.isNew
        ? "Programs use it by the name “\(signIn.account ?? "")”. A key for its chats opens nothing else."
        : "It runs in the background and starts again after a restart. Look for the paper plane in the menu bar.")
        .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.top, 10)
      Spacer()
      if signIn.purpose == .setup || signIn.isNew {
        MainButton("Give an Agent a Key", action: openAccess)
        Button("Later", action: close).buttonStyle(.link).padding(.top, 12)
      } else {
        MainButton("Done", action: close)
      }
    }
  }

  private func failed(_ message: String, _ hint: String?) -> some View {
    VStack(spacing: 0) {
      Spacer()
      Mark(symbol: "exclamationmark", tint: .orange)
      Heading(title: "Sign-in did not finish", detail: message).padding(.top, 18)
      if let hint {
        Text(hint).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center).textSelection(.enabled).padding(.top, 8)
      }
      Spacer()
      MainButton("Try Again") { signIn.start() }
      Button("Close", action: close).buttonStyle(.link).padding(.top, 12)
    }
  }
}

/// The service's own name for a new account. Telegram does not see it.
private struct NameStep: View {
  let signIn: SignIn
  @State private var name: String

  init(signIn: SignIn) {
    self.signIn = signIn
    var taken: [String] = []
    if case .add(let names) = signIn.purpose { taken = names }
    _name = State(initialValue: ServiceAccount.suggestion(taken: taken))
  }

  var body: some View {
    VStack(spacing: 0) {
      Spacer()
      Mark(symbol: "person.badge.plus", tint: Color(nsColor: AppIdentity.blue))
      Heading(title: "Add an account", detail: "Give it a short name. Programs choose the account by it.").padding(.top, 18)
      InputField(example: "work", text: $name, good: ServiceAccount.isName(name), wrong: signIn.mistake != nil, starts: true)
        .onSubmit(send).frame(width: 280).padding(.top, 24)
      MistakeLine(text: signIn.mistake ?? "")
      Text("Lowercase letters, digits and hyphens").font(.callout).foregroundStyle(.secondary)
      Spacer()
      MainButton("Continue", action: send).disabled(!ServiceAccount.isName(name))
    }
  }
  private func send() { signIn.answer(name: name) }
}

/// The two values that Telegram gives to every app.
private struct KeysStep: View {
  let signIn: SignIn
  @State private var id = ""
  @State private var hash = ""

  private var goodID: Bool { SignIn.isKeyID(trimmed(id)) }
  private var goodHash: Bool { SignIn.isKeyHash(trimmed(hash)) }
  private var valid: Bool { goodID && goodHash }
  private func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(spacing: 0) {
      BrandMark(side: 68)
      Heading(title: "Connect StitchGram to Telegram", detail: "Telegram gives every app two values. You need them once.").padding(.top, 16)
      Spacer(minLength: 16)
      Steps(["Open [my.telegram.org](https://my.telegram.org/apps) and sign in", "Create an app. Any name works", "Copy **api_id** and **api_hash** here"])
      Spacer(minLength: 16)
      VStack(spacing: 12) {
        InputField(label: "App api_id", example: "12345678", text: $id, good: goodID, wrong: signIn.mistake != nil, starts: true)
        InputField(label: "App api_hash", example: "32 letters and digits", text: $hash, secret: true, good: goodHash, wrong: signIn.mistake != nil)
      }
      .onSubmit(send)
      MistakeLine(text: signIn.mistake ?? "")
      Spacer(minLength: 8)
      MainButton("Continue", working: signIn.waiting, action: send).disabled(!valid)
      Text("Both values and the session stay on this Mac.").font(.caption).foregroundStyle(.secondary).padding(.top, 12)
    }
  }

  private func send() {
    guard valid, !signIn.waiting else { return }
    signIn.answer(keys: trimmed(id), hash: trimmed(hash))
  }
}

/// One question with one field.
private struct AnswerStep: View {
  enum Kind { case phone, code, password }
  let signIn: SignIn
  let symbol, title, detail, prompt: String
  let kind: Kind
  @State private var text = ""

  var body: some View {
    VStack(spacing: 0) {
      Spacer()
      Mark(symbol: symbol, tint: Color(nsColor: AppIdentity.blue))
      Heading(title: title, detail: detail).padding(.top, 18)
      InputField(example: prompt, text: $text, secret: kind == .password, wrong: signIn.mistake != nil, starts: true)
        .multilineTextAlignment(.center).font(kind == .code ? .title2.monospacedDigit() : .body)
        .onSubmit(send)
        .frame(width: kind == .code ? 180 : 280).padding(.top, 24)
      MistakeLine(text: signIn.mistake ?? "")
      Spacer()
      MainButton("Continue", working: signIn.waiting, action: send).disabled(answer.isEmpty)
      Button(signIn.usesPhone ? "Use QR Code Instead" : "Start Over") { signIn.use(phone: false) }.buttonStyle(.link).padding(.top, 12)
    }
    .id(title)
    .onChange(of: signIn.mistake) { _, mistake in
      if mistake != nil, kind != .phone { text = "" }
    }
  }

  private var answer: String {
    kind == .password ? text : text.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  private func send() {
    guard !answer.isEmpty, !signIn.waiting else { return }
    signIn.answer(answer)
  }
}

// MARK: Parts

private struct Mark: View {
  let symbol: String
  let tint: Color
  var body: some View {
    Image(systemName: symbol).font(.system(size: 30, weight: .semibold)).foregroundStyle(.white)
      .frame(width: 68, height: 68).background(tint.gradient, in: .circle)
      .accessibilityHidden(true)
  }
}

/// A field that is easy to see: a name above it, an example inside, and a check mark for a value of the right form.
private struct InputField: View {
  var label: String?
  let example: String
  @Binding var text: String
  var secret = false
  var good = false
  let wrong: Bool
  /// The field takes the keyboard when it appears and after a mistake.
  var starts = false
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      if let label { Text(label).font(.callout.weight(.medium)).accessibilityHidden(true) }
      HStack(spacing: 8) {
        Group {
          if secret { SecureField(label ?? example, text: $text, prompt: Text(verbatim: "")) } else {
            TextField(label ?? example, text: $text, prompt: Text(verbatim: ""))
          }
        }
        .textFieldStyle(.plain).labelsHidden().focused($focused)
        // The system draws its own example as bright as an answer while the field is inactive.
        .overlay(alignment: label == nil ? .center : .leading) {
          if text.isEmpty { Text(verbatim: example).foregroundStyle(.tertiary).allowsHitTesting(false).accessibilityHidden(true) }
        }
        if good { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Looks right") }
      }
      .padding(.horizontal, 12).frame(height: 38)
      .background(.primary.opacity(0.07), in: shape)
      .overlay { shape.strokeBorder(border, lineWidth: focused ? 2 : 1) }
      .contentShape(shape).onTapGesture { focused = true }
    }
    .onAppear { if starts { focused = true } }
    .onChange(of: wrong) { if starts { focused = true } }
  }

  private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 10, style: .continuous) }
  private var border: Color { wrong ? .red : focused ? .accentColor : .primary.opacity(0.16) }
}

private struct Heading: View {
  let title, detail: String
  var body: some View {
    VStack(spacing: 6) {
      Text(title).font(.title2.weight(.semibold))
      Text(detail).foregroundStyle(.secondary)
    }
    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
  }
}

private struct Steps: View {
  let steps: [LocalizedStringKey]
  init(_ steps: [LocalizedStringKey]) { self.steps = steps }
  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      ForEach(steps.indices, id: \.self) { index in
        HStack(spacing: 10) {
          Text("\(index + 1)").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            .frame(width: 20, height: 20).background(.quaternary, in: .circle)
          Text(steps[index])
        }
      }
    }
  }
}

/// Keeps its height, so the fields do not jump when a mistake appears.
private struct MistakeLine: View {
  let text: String
  var body: some View {
    Text(text).font(.callout).foregroundStyle(.red).lineLimit(1).frame(height: 18).padding(.top, 8)
  }
}

private struct MainButton: View {
  let title: String
  let working: Bool
  let action: () -> Void
  init(_ title: String, working: Bool = false, action: @escaping () -> Void) {
    self.title = title
    self.working = working
    self.action = action
  }
  var body: some View {
    Button(action: action) {
      ZStack {
        Text(title).opacity(working ? 0 : 1)
        if working { ProgressView().controlSize(.small) }
      }
      .frame(maxWidth: .infinity)
    }
    .buttonStyle(.borderedProminent).controlSize(.large).keyboardShortcut(.defaultAction)
  }
}
