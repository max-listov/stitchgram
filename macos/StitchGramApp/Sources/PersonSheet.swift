import SwiftUI

struct NewPersonSheet: View {
  let store: ServiceStore
  let account: String
  @Environment(\.dismiss) private var dismiss
  @State private var person: Peer?
  @State private var note = ""
  @State private var action = StitchWork()

  init(store: ServiceStore, account: String, person: Peer? = nil) {
    self.store = store
    self.account = account
    _person = State(initialValue: person)
  }

  var body: some View {
    if let person {
      confirm(person)
    } else {
      PeerPicker(store: store, account: account, title: "Allow Direct Messages", prompt: "Name, @username or ID", kinds: [.person, .bot],
                 taken: Set((store.access?.recipients ?? []).map(\.id)), takenNote: "Allowed") { person = $0 }
    }
  }

  private func confirm(_ person: Peer) -> some View {
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos.of(account), id: person.id, name: person.title, detail: person.facts)
    } content: {
      SwiftUI.Section {
        NoteField(note: $note)
      } footer: {
        Text("Every agent with the owner key can then write to this \(person.kind == .bot ? "bot" : "person") in your name.")
      }
    } buttons: {
      Button("Back") { self.person = nil }
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Allow…") {
        action.run({ try await store.add(person, note: NoteField.clean(note), to: account) }, then: { dismiss() })
      }
      .keyboardShortcut(.defaultAction).disabled(action.isRunning)
    }
  }
}

/// The note is the owner's own. The name always comes from Telegram.
struct NoteSheet: View {
  let store: ServiceStore
  let person: Person
  let account: String
  @Environment(\.dismiss) private var dismiss
  @State private var note: String
  @State private var action = StitchWork()

  init(store: ServiceStore, person: Person, account: String) {
    self.store = store
    self.account = account
    self.person = person
    _note = State(initialValue: person.note)
  }

  var body: some View {
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos.of(account), id: person.id, name: person.name, detail: person.facts)
    } content: {
      NoteField(note: $note)
    } buttons: {
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Save") { action.run({ try await store.setNote(NoteField.clean(note), for: person, of: account) }, then: { dismiss() }) }
        .keyboardShortcut(.defaultAction).disabled(action.isRunning || NoteField.clean(note) == person.note)
    }
  }
}

private struct NoteField: View {
  @Binding var note: String
  var body: some View { TextField("Note", text: $note, prompt: Text("Optional. Telegram does not see it.")) }
  static func clean(_ text: String) -> String { String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)) }
}
