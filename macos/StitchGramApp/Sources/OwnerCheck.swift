import LocalAuthentication

/// Asks for Touch ID or the Mac password. A program that controls the screen can press a button, but it cannot pass this.
enum OwnerCheck {
  /// Returns false when the owner cancels.
  static func pass(_ reason: String) async throws -> Bool {
    do {
      return try await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
    } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
      return false
    }
  }
}
