import ExpoModulesCore
import PDFKit
import UIKit

public class PdfPagesModule: Module {
  private let queue = DispatchQueue(label: "me.rxresu.pdf-pages", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("PdfPages")
    AsyncFunction("render") { (uri: String, output: String, index: Int) -> [String: Any] in
      let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("page-render-v2").resolvingSymlinksInPath()
      guard let url = URL(string: uri)?.resolvingSymlinksInPath(), url.isFileURL,
            url.path.hasPrefix(cache.path + "/"), url.lastPathComponent == "document.pdf",
            let document = PDFDocument(url: url), document.pageCount > 0 else {
        throw PdfPagesError("Invalid PDF")
      }
      let count = document.pageCount
      let indices: Range<Int>
      switch output {
      case "pdf": indices = 0..<0
      case "thumbnail": indices = 0..<1
      case "page":
        let page = min(max(index, 0), count - 1)
        indices = page..<(page + 1)
      case "all": indices = 0..<count
      default: throw PdfPagesError("Invalid output")
      }
      let directory = url.deletingLastPathComponent()
      let pages = try indices.map { pageIndex in
        try autoreleasepool {
          try self.image(document, at: pageIndex, in: directory, thumbnail: output == "thumbnail")
        }
      }
      return ["pageCount": count, "pages": pages]
    }.runOnQueue(queue)
  }

  private func image(_ document: PDFDocument, at index: Int, in directory: URL, thumbnail: Bool) throws -> [String: Any] {
    guard let page = document.page(at: index) else { throw PdfPagesError("Invalid page") }
    let box = page.bounds(for: .mediaBox)
    guard box.width.isFinite, box.height.isFinite, box.width > 0, box.height > 0 else {
      throw PdfPagesError("Invalid page dimensions")
    }
    let file = directory.appendingPathComponent(thumbnail ? "thumbnail.png" : "\(index).png")
    if !FileManager.default.fileExists(atPath: file.path) {
      // A4 at 1x covers a 170 pt thumbnail on a 3x screen. Cap unusually large pages before allocating.
      let limit = thumbnail ? 1_500_000.0 : 8_000_000.0
      // The area cap alone still allows extremely long, narrow bitmaps that exceed GPU texture limits.
      let maxSide = thumbnail ? 2048.0 : 8192.0
      let scale = min(thumbnail ? 1.0 : 2.0, sqrt(limit / box.width / box.height), maxSide / max(box.width, box.height))
      let width = max(1, floor(box.width * scale)), height = max(1, floor(box.height * scale))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { context in
        UIColor.white.setFill()
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let cg = context.cgContext
        cg.translateBy(x: 0, y: height)
        cg.scaleBy(x: scale, y: -scale)
        cg.translateBy(x: -box.minX, y: -box.minY)
        page.draw(with: .mediaBox, to: cg)
      }
      guard let png = image.pngData() else { throw PdfPagesError("PNG encoding failed") }
      try png.write(to: file, options: .atomic)
    }
    return ["index": index, "uri": file.absoluteString, "width": box.width, "height": box.height]
  }
}

private struct PdfPagesError: Error, LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}
