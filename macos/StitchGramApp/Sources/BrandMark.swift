import SwiftUI

/// The folded plane of StitchGram on its light tile. The colors are those of the app icon and stay the same in the dark.
struct BrandMark: View {
  let side: CGFloat

  var body: some View {
    Image(nsImage: AppIdentity.planeIcon(side * 0.68)).renderingMode(.template)
      .foregroundStyle(Color(red: 0.06, green: 0.48, blue: 0.75))
      .frame(width: side, height: side)
      .background(Color(red: 0.92, green: 0.96, blue: 1), in: .rect(cornerRadius: side * 0.24, style: .continuous))
      .accessibilityHidden(true)
  }
}
