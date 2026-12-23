import AppKit
import SwiftUI

/// The mark of an agent runtime. A runtime without a mark is shown by its name only.
struct AgentIcon: View {
  let agent: String
  let size: CGFloat

  var body: some View {
    if let image = Self.image(agent, size: size) {
      Image(nsImage: image).interpolation(.high).foregroundStyle(.primary).accessibilityHidden(true)
    }
  }

  static func mark(_ agent: String) -> String? {
    let word = agent.lowercased().prefix { $0.isLetter }
    return AgentMarks.all[String(word)] == nil ? nil : String(word)
  }

  @MainActor private static var drawn: [String: NSImage] = [:]
  @MainActor static func image(_ agent: String, size: CGFloat) -> NSImage? {
    guard let name = mark(agent), let mark = AgentMarks.all[name] else { return nil }
    let key = "\(name) \(size)"
    if let image = drawn[key] { return image }
    guard let image = Data(base64Encoded: mark.png).flatMap(NSImage.init(data:)) else { return nil }
    image.size = NSSize(width: size, height: size)
    image.isTemplate = mark.template
    drawn[key] = image
    return image
  }
}

/// The agent's mark, or a quiet sign for a program without one.
struct CallerIcon: View {
  static let program = "terminal"
  let agent: String?
  let size: CGFloat

  var body: some View {
    if let agent, AgentIcon.mark(agent) != nil {
      AgentIcon(agent: agent, size: size)
    } else {
      Image(systemName: Self.program).font(.system(size: size * 0.8)).foregroundStyle(.tertiary).accessibilityHidden(true)
    }
  }
}
