import AppKit
import Observation
import SwiftUI

/// Profile photos of the peers on screen. The service reads them from Telegram. Each account sees its own.
@MainActor @Observable
final class Photos {
  struct Key: Hashable { let account, peer: String }
  private(set) var images: [Key: NSImage] = [:]
  @ObservationIgnored private var checked: [Key: Date] = [:]
  @ObservationIgnored private var generation = 0
  @ObservationIgnored var read: @MainActor (_ account: String, _ peer: String) async throws -> Data? = { _, _ in nil }
  private static let fresh: TimeInterval = 6 * 3600
  private static let retry: TimeInterval = 60

  /// Asks once per peer. The old photo stays visible while a new one loads.
  func want(_ key: Key, now: Date = .now) {
    guard checked[key].map({ now >= $0 }) != false else { return }
    checked[key] = now + Self.fresh
    let generation = generation
    Task {
      do {
        let data = try await read(key.account, key.peer)
        guard generation == self.generation else { return }
        if let image = data.flatMap(NSImage.init(data:)) { images[key] = image }
        else if images[key] != nil { images[key] = nil }
        // The service answers the same way for "no photo" and "not available now".
        if data == nil { checked[key] = now + Self.retry * 10 }
      } catch {
        if generation == self.generation { checked[key] = now + Self.retry }
      }
    }
  }

  func of(_ account: String?) -> Album { Album(photos: self, account: account ?? ServiceStore.mainAccount) }

  /// Another connection can use another account.
  func clear() {
    generation += 1
    images = [:]
    checked = [:]
  }
}

/// The photos that one account sees.
@MainActor
struct Album {
  let photos: Photos
  let account: String
  func image(_ peer: String) -> NSImage? { photos.images[.init(account: account, peer: peer)] }
  func want(_ peer: String) { photos.want(.init(account: account, peer: peer)) }
}

/// The letter and colour for a peer without a photo.
struct Monogram: Equatable {
  let letter: String
  let hue: Int
  private static let palette: [NSColor] = [.systemRed, .systemOrange, .systemPurple, .systemGreen, .systemTeal, .systemBlue, .systemPink]

  init(peer: String, name: String) {
    letter = name.first { $0.isLetter || $0.isNumber }.map { String($0).uppercased() } ?? "?"
    hue = peer.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0xffff } % Self.palette.count
  }
  var color: NSColor { Self.palette[hue] }

  func image(_ size: CGFloat) -> NSImage {
    NSImage(size: NSSize(width: size, height: size), flipped: false) { rect in
      color.setFill()
      NSBezierPath(ovalIn: rect).fill()
      let text = NSAttributedString(string: letter, attributes: [
        .font: NSFont.systemFont(ofSize: size * 0.46, weight: .semibold), .foregroundColor: NSColor.white,
      ])
      let bounds = text.size()
      text.draw(at: NSPoint(x: rect.midX - bounds.width / 2, y: rect.midY - bounds.height / 2))
      return true
    }
  }
}

extension NSImage {
  /// A square photo cut to a circle.
  func circle(_ size: CGFloat) -> NSImage {
    NSImage(size: NSSize(width: size, height: size), flipped: false) { [self] rect in
      NSGraphicsContext.current?.imageInterpolation = .high
      NSBezierPath(ovalIn: rect).addClip()
      draw(in: rect)
      let edge = NSBezierPath(ovalIn: rect.insetBy(dx: 0.25, dy: 0.25))
      edge.lineWidth = 0.5
      NSColor.labelColor.withAlphaComponent(0.14).setStroke()
      edge.stroke()
      return true
    }
  }
}

struct Avatar: View {
  let photos: Album
  let peer: String
  let name: String
  let size: CGFloat

  var body: some View {
    Group {
      if let image = photos.image(peer) {
        Image(nsImage: image).resizable().interpolation(.high).scaledToFill()
      } else {
        Image(nsImage: Monogram(peer: peer, name: name).image(size))
      }
    }
    .frame(width: size, height: size).clipShape(.circle)
    // A dark photo keeps its edge on a dark background.
    .overlay(Circle().strokeBorder(.primary.opacity(0.14), lineWidth: 0.5))
    .task(id: Photos.Key(account: photos.account, peer: peer)) { photos.want(peer) }
    .accessibilityHidden(true)
  }
}

/// The chat's photo with the action on its corner, or the action alone when no chat is involved.
struct EntryAvatar: View {
  let photos: Photos
  let entry: Entry
  let size: CGFloat

  var body: some View {
    if let peer = entry.pictured {
      Avatar(photos: photos.of(entry.account), peer: peer, name: entry.place ?? peer, size: size)
        .overlay(alignment: .bottomTrailing) {
          let tint: Color = entry.isProblem ? entry.statusColor
            : entry.changes ? Color(nsColor: AppIdentity.blue) : Color(nsColor: .systemGray)
          Image(systemName: entry.verb.symbol)
            .font(.system(size: size * 0.24, weight: .bold)).foregroundStyle(.white)
            .frame(width: size * 0.5, height: size * 0.5)
            .background(tint, in: .circle)
            .offset(x: size * 0.14, y: size * 0.1)
        }
        .accessibilityHidden(true)
    } else {
      EntryIcon(entry: entry, size: size)
    }
  }
}
