import ExpoModulesCore
import Photos
import UIKit

// The newest photos of the iPhone, for holding the paperclip of the message box (apps/web/src/phone/hold-photos.tsx).
// All of it runs on the main thread, where Photos also gives its answers.
public final class RecentPhotosModule: Module {
  private static let count = 5
  // Small ones, sharp on a screen with three pixels to a point.
  private static let smallSide: CGFloat = 300
  // Of the photo that is sent: within what a Yana server takes.
  private static let longSide = 4096
  // A small picture that is not on the phone by then is left out.
  private static let waitSeconds = 1.5

  public func definition() -> ModuleDefinition {
    Name("RecentPhotos")

    // `asked`: the person was asked just now, so the finger has left the paperclip.
    AsyncFunction("list") { (promise: Promise) in
      let asked = PHPhotoLibrary.authorizationStatus(for: .readWrite) == .notDetermined
      PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
        DispatchQueue.main.async {
          let allowed = status == .authorized || status == .limited
          guard allowed, !asked else {
            promise.resolve(["asked": asked, "allowed": allowed, "photos": [[String: String]]()])
            return
          }
          self.newest { photos in promise.resolve(["asked": false, "allowed": true, "photos": photos]) }
        }
      }
    }.runOnQueue(.main)

    // One of them as a JPEG in base64, without the place where it was taken. It may have to come from iCloud first.
    AsyncFunction("photo") { (id: String, promise: Promise) in
      guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
        promise.reject("ERR_PHOTO", "The photo is gone")
        return
      }
      let options = PHImageRequestOptions()
      options.deliveryMode = .highQualityFormat
      options.resizeMode = .exact
      options.isNetworkAccessAllowed = true
      let scale = min(1, CGFloat(Self.longSide) / CGFloat(max(asset.pixelWidth, asset.pixelHeight, 1)))
      let size = CGSize(width: CGFloat(asset.pixelWidth) * scale, height: CGFloat(asset.pixelHeight) * scale)
      PHImageManager.default().requestImage(for: asset, targetSize: size, contentMode: .aspectFit, options: options) {
        image, _ in
        DispatchQueue.global(qos: .userInitiated).async {
          guard let data = image?.jpegData(compressionQuality: 0.9) else {
            promise.reject("ERR_PHOTO", "The photo could not be read")
            return
          }
          promise.resolve(data.base64EncodedString())
        }
      }
    }.runOnQueue(.main)
  }

  private func newest(_ done: @escaping ([[String: String]]) -> Void) {
    let newestFirst = PHFetchOptions()
    newestFirst.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    newestFirst.fetchLimit = Self.count
    let found = PHAsset.fetchAssets(with: .image, options: newestFirst)
    let assets = found.objects(at: IndexSet(integersIn: 0..<found.count))

    // Photos gives a rough picture first and a better one after it, or none when that one is only in iCloud.
    let options = PHImageRequestOptions()
    options.deliveryMode = .opportunistic
    options.resizeMode = .fast
    let size = CGSize(width: Self.smallSide, height: Self.smallSide)
    var pictures: [String: UIImage] = [:]
    var waiting = Set(assets.map(\.localIdentifier))
    var finished = false
    let finish = {
      guard !finished else { return }
      finished = true
      done(
        assets.compactMap { asset in
          guard let data = pictures[asset.localIdentifier]?.jpegData(compressionQuality: 0.8) else { return nil }
          return ["id": asset.localIdentifier, "name": Self.name(of: asset), "picture": data.base64EncodedString()]
        })
    }
    for asset in assets {
      let id = asset.localIdentifier
      PHImageManager.default().requestImage(for: asset, targetSize: size, contentMode: .aspectFill, options: options) {
        image, info in
        if let image { pictures[id] = image }
        if info?[PHImageResultIsDegradedKey] as? Bool == true { return }
        waiting.remove(id)
        if waiting.isEmpty { finish() }
      }
    }
    if assets.isEmpty { finish() }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.waitSeconds, execute: finish)
  }

  // Its name on the phone, with the ending of what is sent.
  private static func name(of asset: PHAsset) -> String {
    let original = PHAssetResource.assetResources(for: asset).first?.originalFilename ?? "photo"
    return (original as NSString).deletingPathExtension + ".jpg"
  }
}
