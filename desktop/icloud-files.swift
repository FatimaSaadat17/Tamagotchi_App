import Foundation

let syncName = "^[a-f0-9-]{36}\\.json$"
let placeholderName = "^\\.[a-f0-9-]{36}\\.json\\.icloud$"
let manager = FileManager.default
let coordinator = NSFileCoordinator(filePresenter: nil)
let maxFileSize = 32 * 1024 * 1024

func load(folder: URL) throws -> Data {
    let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .ubiquitousItemDownloadingStatusKey]
    let files = try manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))
    var documents: [[String]] = []
    var pending = false

    for file in files.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
        let name = file.lastPathComponent
        if name.range(of: placeholderName, options: .regularExpression) != nil {
            let target = String(name.dropFirst().dropLast(7))
            try? manager.startDownloadingUbiquitousItem(at: folder.appendingPathComponent(target))
            pending = true
            continue
        }
        guard name.range(of: syncName, options: .regularExpression) != nil else { continue }
        let properties = try file.resourceValues(forKeys: keys)
        guard properties.isRegularFile == true && properties.isSymbolicLink != true else { continue }
        if properties.ubiquitousItemDownloadingStatus == .notDownloaded {
            try? manager.startDownloadingUbiquitousItem(at: file)
            pending = true
            continue
        }
        if properties.fileSize ?? 0 > maxFileSize { throw CocoaError(.fileReadTooLarge) }
        var coordinationError: NSError?
        var read: Result<Data, Error>?
        coordinator.coordinate(readingItemAt: file, options: .withoutChanges, error: &coordinationError) { url in
            read = Result { try Data(contentsOf: url) }
        }
        if let coordinationError { throw coordinationError }
        guard let read, let content = String(data: try read.get(), encoding: .utf8) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        documents.append([String(name.dropLast(5)), content])
    }

    return try JSONSerialization.data(withJSONObject: ["documents": documents, "pending": pending])
}

guard CommandLine.arguments.count == 2 else { exit(2) }
do {
    let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    FileHandle.standardOutput.write(try load(folder: folder))
} catch {
    exit(1)
}
