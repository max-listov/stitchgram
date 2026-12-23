import SwiftUI

struct NewPersonSheet: View {
  let store: ServiceStore
  @Environment(\.dismiss) private var dismiss
  @State private var person: Peer?
  @State private var note = ""
  @State private var action = SheetAction()

  init(store: ServiceStore, person: Peer? = nil) {
    self.store = store
    _person = State(initialValue: person)
  }

  var body: some View {
    if let person {
      confirm(person)
    } else {
      PeerPicker(store: store, title: "Allow Direct Messages", prompt: "Name, @username or ID", kinds: [.person, .bot],
                 taken: Set((store.access?.recipients ?? []).map(\.id)), takenNote: "Allowed") { person = $0 }
    }
  }

  private func confirm(_ person: Peer) -> some View {
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos, id: person.id, name: person.title, detail: person.facts)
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
        action.run({ try await store.add(person, note: NoteField.clean(note)) }, then: { dismiss() })
      }
      .keyboardShortcut(.defaultAction).disabled(action.working)
    }
  }
}

/// The note is the owner's own. The name always comes from Telegram.
struct NoteSheet: View {
  let store: ServiceStore
  let person: Person
  @Environment(\.dismiss) private var dismiss
  @State private var note: String
  @State private var action = SheetAction()

  init(store: ServiceStore, person: Person) {
    self.store = store
    self.person = person
    _note = State(initialValue: person.note)
  }

  var body: some View {
    SheetFrame(action: action) {
      PeerTitle(photos: store.photos, id: person.id, name: person.name, detail: person.facts)
    } content: {
      NoteField(note: $note)
    } buttons: {
      Spacer()
      Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
      Button("Save") { action.run({ try await store.setNote(NoteField.clean(note), for: person) }, then: { dismiss() }) }
        .keyboardShortcut(.defaultAction).disabled(action.working || NoteField.clean(note) == person.note)
    }
  }
}

private struct NoteField: View {
  @Binding var note: String
  var body: some View { TextField("Note", text: $note, prompt: Text("Optional. Telegram does not see it.")) }
  static func clean(_ text: String) -> String { String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)) }
}
