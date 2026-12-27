import AppKit
import SwiftUI

/// The mark of an agent runtime. A runtime without a mark is shown by its name only.
struct AgentIcon: View {
  let agent: String
  let size: CGFloat

  var body: some View {
    if let image = StitchMarks.agents.image(agent, size: size) {
      Image(nsImage: image).interpolation(.high).foregroundStyle(.primary).accessibilityHidden(true)
    }
  }
}

/// The agent's mark, or a quiet sign for a program without one.
struct CallerIcon: View {
  static let program = "terminal"
  let agent: String?
  let size: CGFloat

  var body: some View {
    if let agent, StitchMarks.agents.word(for: agent) != nil {
      AgentIcon(agent: agent, size: size)
    } else {
      Image(systemName: Self.program).font(.system(size: size * 0.8)).foregroundStyle(.tertiary).accessibilityHidden(true)
    }
  }
}
