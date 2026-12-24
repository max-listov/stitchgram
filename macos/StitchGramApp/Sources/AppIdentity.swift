import AppKit

enum AppIdentity {
  static let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "StitchGram"
  static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
  static let isDevelopment = Bundle.main.bundleIdentifier?.hasSuffix(".dev") == true
  /// Every build has this mark and the DEV icon. Only a release leaves the mark out and has the ordinary icon.
  static let isTreeBuild = Bundle.main.object(forInfoDictionaryKey: "StitchGramTreeBuild") as? Bool == true
  static func versionText(tree: Bool = isTreeBuild) -> String { tree ? "\(version) · DEV, from the source folder" : version }

  static let blue = NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
      ? NSColor(srgbRed: 0.36, green: 0.73, blue: 0.94, alpha: 1)
      : NSColor(srgbRed: 0.06, green: 0.48, blue: 0.75, alpha: 1)
  }

  /// The folded plane from the StitchGram mark, reduced to two pieces for the menu bar.
  static func planeIcon(_ side: CGFloat = 18) -> NSImage {
    let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { bounds in
      let scale = bounds.width / 18
      func piece(_ points: [(CGFloat, CGFloat)]) {
        let path = NSBezierPath()
        path.move(to: NSPoint(x: points[0].0 * scale, y: points[0].1 * scale))
        for point in points.dropFirst() { path.line(to: NSPoint(x: point.0 * scale, y: point.1 * scale)) }
        path.close()
        path.lineJoinStyle = .round
        path.lineWidth = 1.1 * scale
        NSColor.black.setFill()
        NSColor.black.setStroke()
        path.fill()
        path.stroke()
      }
      piece([(15.4, 2.4), (2.0, 8.8), (4.9, 11.1)])
      piece([(16.2, 3.2), (6.6, 12.1), (6.7, 15.6), (8.5, 13.6), (12.5, 15.2)])
      return true
    }
    image.isTemplate = true
    image.accessibilityDescription = name
    return image
  }
}

/// The app shows a Dock icon only while its window is open.
@MainActor
enum DockPresence {
  static func show() { StitchApp.showInDock() }
  static func hide() { StitchApp.hideInDock() }
}
