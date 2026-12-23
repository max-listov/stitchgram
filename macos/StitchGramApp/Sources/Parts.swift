import SwiftUI

extension Outcome {
  var color: Color {
    switch self {
    case .running: .blue
    case .succeeded, .unrecognized: .secondary
    case .refused, .unknown: .orange
    case .failed: .red
    }
  }
  var symbol: String {
    switch self {
    case .running: "circle.dotted"
    case .succeeded: "checkmark"
    case .refused: "nosign"
    case .failed: "xmark"
    case .unknown, .unrecognized: "questionmark"
    }
  }
}

extension Entry {
  var statusColor: Color { asked ? .blue : outcome.color }
  var statusSymbol: String { asked ? "hand.raised" : outcome.symbol }
}

/// A change has a coloured icon and a read has a quiet one.
struct EntryIcon: View {
  let entry: Entry
  let size: CGFloat
  var body: some View {
    let tint: Color = entry.isProblem ? entry.statusColor
      : entry.changes ? Color(nsColor: AppIdentity.blue) : .secondary
    Image(systemName: entry.verb.symbol)
      .font(.system(size: size * 0.44, weight: .semibold)).foregroundStyle(tint)
      .frame(width: size, height: size)
      .background(tint.opacity(0.14), in: .rect(cornerRadius: size * 0.28, style: .continuous))
      .accessibilityHidden(true)
  }
}

struct ProblemView: View {
  let problem: ServiceProblem
  let store: ServiceStore
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(problem.advice).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      ProblemActions(problem: problem, store: store)
    }
  }
}

/// What the person can do about it on this Mac.
struct ProblemActions: View {
  let problem: ServiceProblem
  let store: ServiceStore
  var body: some View {
    if store.needsSetup {
      Button("Connect Telegram…") { store.openSignIn?(.setup) }
    } else if problem == .unreachable, store.managesLocalService {
      LocalServiceButton(action: .start, store: store)
      if store.managesAccounts { Button("Sign In Again…") { store.openSignIn?(.again(account: ServiceStore.mainAccount)) } }
    }
  }
}
