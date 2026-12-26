import CryptoKit
import ExpoModulesCore
import Network

// The direct way at home (apps/web/src/direct.ts): keeps the one address and key whose certificate the web view
// accepts, in memory only, and tells when the phone is on another network, which an iPhone's web view does not tell
// its page.
public final class HomeDirectModule: Module {
  private var monitor: NWPathMonitor?
  private var network: String?

  public func definition() -> ModuleDefinition {
    Name("HomeDirect")
    Events("onNetwork")

    AsyncFunction("setPin") { (host: String, port: Int, key: String) in
      HomeDirectPin.current = HomeDirectPin.Pin(host: host, port: port, key: key)
    }.runOnQueue(.main)

    AsyncFunction("clearPin") {
      HomeDirectPin.current = nil
    }.runOnQueue(.main)

    OnStartObserving("onNetwork") {
      let monitor = NWPathMonitor()
      monitor.pathUpdateHandler = { [weak self] path in self?.follow(path) }
      monitor.start(queue: .main)
      self.monitor = monitor
    }

    OnStopObserving("onNetwork") {
      self.monitor?.cancel()
      self.monitor = nil
    }
  }

  // iOS also gives notice of small things, such as a new DNS server. Another Wi-Fi shows in the address of its router.
  private func follow(_ path: NWPath) {
    var now = ""
    if path.status == .satisfied {
      let kinds: [NWInterface.InterfaceType] = [.wifi, .cellular, .wiredEthernet, .other]
      let routers = path.gateways.filter { if case .hostPort(.ipv4, _) = $0 { true } else { false } }
      now = "\(kinds.filter(path.usesInterfaceType)) \(routers)"
    }
    defer { network = now }
    // The first notice says where the phone is, not that it moved. Without a network there is nothing to check.
    if network != nil, network != now, !now.isEmpty { sendEvent("onNetwork") }
  }
}

// Asked by the web view (patches/react-native-webview), on the main thread as all of this. iOS itself remembers a
// certificate that was accepted, for as long as the app runs: after a change of the pin it still lets the earlier
// server through, which has that same key, but no other.
@objc(HomeDirectPin)
final class HomeDirectPin: NSObject {
  struct Pin {
    let host: String
    let port: Int
    let key: String
  }
  static var current: Pin?

  // What comes before the point of a P-256 key in its SPKI form, which iOS does not give.
  private static let spkiHeader = Data([
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
    0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
  ])
  private static let pointLength = 65

  // Whether this is the person's own server at home. Never for a page that the view itself opens (`page`).
  @objc static func accepts(_ space: URLProtectionSpace, page: URL?) -> Bool {
    guard let pin = current, space.host == pin.host, space.port == pin.port,
      let page, page.host != pin.host || (page.port ?? 443) != pin.port,
      let trust = space.serverTrust,
      let certificate = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
      let key = SecCertificateCopyKey(certificate),
      let point = SecKeyCopyExternalRepresentation(key, nil) as Data?, point.count == pointLength
    else { return false }
    return SHA256.hash(data: spkiHeader + point).map { String(format: "%02x", $0) }.joined() == pin.key
  }
}
