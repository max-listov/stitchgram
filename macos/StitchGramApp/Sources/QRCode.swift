import CoreImage.CIFilterBuiltins
import SwiftUI

/// A code with the mark of StitchGram in its middle. The high correction level leaves enough of it to read.
struct QRCode: View {
  static let side: CGFloat = 212
  let text: String

  var body: some View {
    ZStack {
      if let image = Self.modules(text) {
        Image(decorative: image, scale: 1).resizable()
      }
      BrandMark(side: 40).padding(4).background(.white, in: .rect(cornerRadius: 13, style: .continuous))
    }
    .frame(width: Self.side, height: Self.side)
    .padding(14).background(.white, in: .rect(cornerRadius: 18, style: .continuous))
    .accessibilityLabel("QR code for the Telegram app on your phone")
  }

  static func modules(_ text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "Q"
    // Large whole modules keep sharp edges at any size of the view.
    guard let image = filter.outputImage?.samplingNearest().transformed(by: .init(scaleX: 16, y: 16)) else { return nil }
    return CIContext().createCGImage(image, from: image.extent)
  }
}
