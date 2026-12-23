import SwiftUI

/// Folds of dark blue cloth under a soft light. The glass of the windows takes its color from them.
struct Backdrop: View {
  private struct Fold: Shape {
    let left, right, lift: CGFloat
    func path(in rect: CGRect) -> Path {
      Path { path in
        path.move(to: CGPoint(x: 0, y: rect.height * left))
        path.addCurve(
          to: CGPoint(x: rect.width, y: rect.height * right),
          control1: CGPoint(x: rect.width * 0.32, y: rect.height * (left - lift)),
          control2: CGPoint(x: rect.width * 0.64, y: rect.height * (right + lift)))
        path.addLine(to: CGPoint(x: rect.width, y: rect.height))
        path.addLine(to: CGPoint(x: 0, y: rect.height))
        path.closeSubpath()
      }
    }
  }
  private static let folds: [(left: CGFloat, right: CGFloat, lift: CGFloat, light: Color, dark: Color)] = [
    (0.34, 0.10, 0.22, Color(red: 0.13, green: 0.33, blue: 0.66), Color(red: 0.05, green: 0.12, blue: 0.29)),
    (0.62, 0.38, 0.26, Color(red: 0.10, green: 0.27, blue: 0.58), Color(red: 0.04, green: 0.09, blue: 0.23)),
    (0.86, 0.70, 0.24, Color(red: 0.08, green: 0.21, blue: 0.47), Color(red: 0.02, green: 0.05, blue: 0.14)),
  ]

  var body: some View {
    ZStack {
      LinearGradient(colors: [Color(red: 0.07, green: 0.17, blue: 0.37), Color(red: 0.03, green: 0.06, blue: 0.16)], startPoint: .topLeading, endPoint: .bottomTrailing)
      ForEach(Self.folds.indices, id: \.self) { index in
        let fold = Self.folds[index]
        let shape = Fold(left: fold.left, right: fold.right, lift: fold.lift)
        shape
          .fill(LinearGradient(colors: [fold.light, fold.dark], startPoint: .top, endPoint: .bottom))
          .overlay(shape.stroke(.white.opacity(0.10), lineWidth: 1).blur(radius: 0.6))
          .shadow(color: .black.opacity(0.55), radius: 38, y: -14)
      }
      RadialGradient(colors: [Color(red: 0.45, green: 0.75, blue: 1).opacity(0.22), .clear], center: .init(x: 0.72, y: 0), startRadius: 0, endRadius: 620)
      RadialGradient(colors: [.clear, .black.opacity(0.30)], center: .center, startRadius: 380, endRadius: 900)
    }
    .clipped()
  }
}

/// A short menu bar with the item of the app opened. The system icons are only the surroundings.
struct MenuBar: View {
  static let height: CGFloat = 32
  let waiting: Int64

  var body: some View {
    HStack(spacing: 17) {
      Image(systemName: "apple.logo").font(.system(size: 15))
      Text(verbatim: "StitchGram").fontWeight(.bold)
      Spacer()
      HStack(spacing: 3) {
        Image(nsImage: AppIdentity.planeIcon()).renderingMode(.template)
        if waiting > 0 { Text("\(waiting)").font(.system(size: 11, weight: .semibold).monospacedDigit()) }
      }
      .padding(.horizontal, 9).frame(height: 24).background(.white.opacity(0.24), in: .capsule)
      Image(systemName: "battery.75percent")
      Image(systemName: "wifi")
      Image(systemName: "magnifyingglass")
      Image(systemName: "switch.2")
      Text(Date.now, format: .dateTime.weekday().hour().minute()).monospacedDigit()
    }
    .font(.system(size: 13, weight: .medium)).foregroundStyle(.white)
    .padding(.leading, 20).padding(.trailing, 20)
    .frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.28))
  }
}

/// A curved arrow that leads from one window to the next.
struct Arrow: View {
  let start, end, bend: CGPoint

  var body: some View {
    let angle = atan2(end.y - bend.y, end.x - bend.x)
    Path { path in
      path.move(to: start)
      path.addQuadCurve(to: end, control: bend)
      for side in [-0.5, 0.5] {
        path.move(to: CGPoint(x: end.x - 17 * cos(angle + side), y: end.y - 17 * sin(angle + side)))
        path.addLine(to: end)
      }
    }
    .stroke(Color(red: 0.50, green: 0.80, blue: 1), style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
    .shadow(color: .black.opacity(0.5), radius: 6, y: 3)
  }
}

/// A remark in handwriting on a strip of paper, with the number of its step.
struct Note: View {
  private static let ink = Color(red: 0.05, green: 0.13, blue: 0.30)
  let text: String
  let step: Int?

  var body: some View {
    HStack(spacing: 10) {
      if let step {
        Text("\(step)").font(.system(size: 19, weight: .heavy, design: .rounded)).foregroundStyle(.white)
          .frame(width: 32, height: 32).background(Color(red: 0.12, green: 0.50, blue: 0.90), in: .circle)
      }
      Text(text).font(.custom("Bradley Hand", size: 28).bold()).foregroundStyle(Self.ink)
    }
    .lineLimit(1).fixedSize()
    .padding(.leading, step == nil ? 18 : 9).padding(.trailing, 18).frame(height: 50)
    .background(Color(red: 0.98, green: 0.94, blue: 0.85), in: .rect(cornerRadius: 14))
    .rotationEffect(.degrees(-1))
    .shadow(color: .black.opacity(0.45), radius: 7, y: 4)
    .padding(12)
  }
}

/// The large icon of StitchGram or of the agent.
struct AppTile: View {
  enum Program { case stitchGram, claude }
  let program: Program
  init(_ program: Program) { self.program = program }

  var body: some View {
    ZStack {
      switch program {
      case .stitchGram: BrandMark(side: 96)
      case .claude: AgentIcon(agent: "claude", size: 60)
      }
    }
    .frame(width: 96, height: 96)
    .background(LinearGradient(colors: [.white, Color(red: 0.90, green: 0.94, blue: 0.98)], startPoint: .top, endPoint: .bottom), in: .rect(cornerRadius: 23, style: .continuous))
    .compositingGroup()
    .shadow(color: .black.opacity(0.5), radius: 9, y: 5)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
