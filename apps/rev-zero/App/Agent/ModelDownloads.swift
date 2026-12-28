import CryptoKit
import Foundation
import RevZeroCore

/// One revision of a model on this device, and where its files are.
nonisolated struct ModelPlace: Hashable, Sendable {
    var id: String
    var revision: Int

    /// Not in Caches, which the system empties, and not in backups.
    static let root = URL.applicationSupportDirectory.appending(path: "Models", directoryHint: .isDirectory)

    var folder: URL { Self.root.appending(path: "\(id)/\(revision)", directoryHint: .isDirectory) }
    /// Written after every step, and the only thing believed when the app starts.
    var record: URL { folder.appending(path: "state.json") }
    var incoming: URL { folder.appending(path: ".incoming", directoryHint: .isDirectory) }
    /// A file that arrived whole and is not checked yet.
    func arrived(_ file: UInt32) -> URL { incoming.appending(path: "\(file)") }
    /// What a broken-off transfer needs to go on.
    func rest(_ file: UInt32) -> URL { incoming.appending(path: "\(file).resume") }
}

/// Which file a transfer brings, and the epoch it belongs to. It is written on the transfer itself, which outlives the app.
nonisolated struct TransferLabel: Hashable, Sendable {
    var place: ModelPlace
    var file: UInt32
    var epoch: UInt32

    var text: String { "\(file) \(epoch) \(place.revision) \(place.id)" }

    init(place: ModelPlace, file: UInt32, epoch: UInt32) {
        (self.place, self.file, self.epoch) = (place, file, epoch)
    }

    init?(_ task: URLSessionTask) {
        let parts = (task.taskDescription ?? "").split(separator: " ")
        guard parts.count == 4, let file = UInt32(parts[0]), let epoch = UInt32(parts[1]), let revision = Int(parts[2]) else { return nil }
        self.init(place: ModelPlace(id: String(parts[3]), revision: revision), file: file, epoch: epoch)
    }
}

/// Moves files from Tau's bucket to this device, also while the app is not running. `DeviceModels` decides which and when.
///
/// The system calls this on a thread of its own. A file that arrived has to be moved before that call returns.
nonisolated final class ModelDownloads: NSObject, URLSessionDownloadDelegate {
    static let identifier = "com.taucad.revzero.models"

    enum Report: Sendable {
        case step(ModelPlace, InstallEvent)
        /// Bytes of the file in hand that are here.
        case progress(TransferLabel, Int64)
        /// The system has told everything that happened while the app was away.
        case caughtUp
    }

    private let report: @Sendable (Report) -> Void

    init(report: @escaping @Sendable (Report) -> Void) { self.report = report }

    func session() -> URLSession {
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        configuration.isDiscretionary = false
        configuration.sessionSendsLaunchEvents = true
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    /// The address comes from the hash alone, so no list can point it at another host.
    static func start(_ label: TransferLabel, hash: String, mobileData: Bool, rest: Data?, in session: URLSession) {
        if let rest {
            let task = session.downloadTask(withResumeData: rest)
            // It keeps the settings of the request it goes on with. One that may not use mobile data starts again.
            if !mobileData || (task.currentRequest ?? task.originalRequest)?.allowsCellularAccess != false {
                task.taskDescription = label.text
                return task.resume()
            }
            task.cancel()
        }
        var request = URLRequest(url: Configuration.files.appending(path: "blobs/sha256/\(hash)"))
        request.allowsCellularAccess = mobileData
        request.allowsExpensiveNetworkAccess = mobileData
        request.allowsConstrainedNetworkAccess = mobileData
        let task = session.downloadTask(with: request)
        task.taskDescription = label.text
        task.resume()
    }

    func urlSession(_ session: URLSession, downloadTask task: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let label = TransferLabel(task) else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 || status == 206 else {
            // Asking again helps only when the server was busy or broken.
            let failure: FetchFailure = status == 408 || status == 429 || status >= 500 ? .connection : .refused
            return report(.step(label.place, .failed(epoch: label.epoch, failure: failure)))
        }
        do {
            let arrived = label.place.arrived(label.file)
            try? FileManager.default.removeItem(at: arrived)
            try FileManager.default.moveItem(at: location, to: arrived)
            report(.step(label.place, .arrived(epoch: label.epoch)))
        } catch {
            report(.step(label.place, .failed(epoch: label.epoch, failure: Self.failure(error))))
        }
    }

    func urlSession(
        _ session: URLSession, downloadTask task: URLSessionDownloadTask, didWriteData bytes: Int64,
        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
    ) {
        if let label = TransferLabel(task) { report(.progress(label, totalBytesWritten)) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let error, let label = TransferLabel(task) else { return }
        if let rest = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
            try? rest.write(to: label.place.rest(label.file), options: .atomic)
        }
        report(.step(label.place, .failed(epoch: label.epoch, failure: Self.failure(error))))
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) { report(.caughtUp) }

    private static func failure(_ error: any Error) -> FetchFailure {
        var next: NSError? = error as NSError
        while let error = next {
            let isFull = switch (error.domain, error.code) {
            case (NSCocoaErrorDomain, CocoaError.fileWriteOutOfSpace.rawValue), (NSPOSIXErrorDomain, Int(ENOSPC)),
                 (NSURLErrorDomain, NSURLErrorCannotWriteToFile): true
            default: false
            }
            if isFull { return .space }
            next = error.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return .connection
    }
}

/// The files of the models. Everything that touches the disk is here, one call at a time and off the main actor.
actor ModelStore {
    /// Every model with a readable record. A folder without one is of no use and is deleted.
    nonisolated static func records() -> [ModelRecord] {
        let files = FileManager.default
        func folders(in folder: URL) -> [URL] {
            (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        }
        return folders(in: ModelPlace.root).flatMap(folders(in:)).compactMap { folder in
            if let data = try? Data(contentsOf: folder.appending(path: "state.json")),
               let record = try? JSONDecoder().decode(ModelRecord.self, from: data), record.isSound,
               record.place.folder.lastPathComponent == folder.lastPathComponent,
               record.entry.id == folder.deletingLastPathComponent().lastPathComponent { return record }
            try? files.removeItem(at: folder)
            return nil
        }
    }

    func save(_ record: ModelRecord) throws {
        var root = ModelPlace.root
        if !FileManager.default.fileExists(atPath: root.path(percentEncoded: false)) {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try root.setResourceValues(values)
        }
        try FileManager.default.createDirectory(at: record.place.incoming, withIntermediateDirectories: true)
        try JSONEncoder().encode(record).write(to: record.place.record, options: .atomic)
    }

    /// What the disk can spare, or `nil` when the system does not say.
    func free() -> UInt64? {
        let values = try? URL.applicationSupportDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage.map { UInt64(max(0, $0)) }
    }

    func isWhole(_ entry: DeviceModelEntry) -> Bool {
        entry.files.allSatisfy { Self.size(of: entry.place.folder.appending(path: $0.path)) == $0.bytes }
    }

    func hasArrived(_ file: UInt32, of place: ModelPlace) -> Bool { Self.size(of: place.arrived(file)) != nil }

    /// Used once: what is needed to go on is written again when the transfer breaks off again.
    func takeRest(_ file: UInt32, of place: ModelPlace) -> Data? {
        defer { try? FileManager.default.removeItem(at: place.rest(file)) }
        return try? Data(contentsOf: place.rest(file))
    }

    func keepRest(_ data: Data, _ file: UInt32, of place: ModelPlace) { try? data.write(to: place.rest(file), options: .atomic) }

    /// Forget what arrived of a file.
    func clear(_ file: UInt32, of place: ModelPlace) {
        try? FileManager.default.removeItem(at: place.arrived(file))
        try? FileManager.default.removeItem(at: place.rest(file))
    }

    func tidy(_ place: ModelPlace) { try? FileManager.default.removeItem(at: place.incoming) }

    func delete(_ place: ModelPlace) {
        // Without its record, the rest of a deletion that was cut short is finished at the next start.
        try? FileManager.default.removeItem(at: place.record)
        try? FileManager.default.removeItem(at: place.folder)
        let parent = place.folder.deletingLastPathComponent()
        if (try? FileManager.default.contentsOfDirectory(atPath: parent.path(percentEncoded: false)))?.isEmpty == true {
            try? FileManager.default.removeItem(at: parent)
        }
    }

    /// Compare a file's length and SHA-256 with the list, and put it in place when both match. It reads gigabytes, so it
    /// runs beside the other calls.
    @concurrent nonisolated static func check(_ index: UInt32, of entry: DeviceModelEntry) async -> Bool {
        guard entry.files.indices.contains(Int(index)) else { return false }
        let file = entry.files[Int(index)]
        let (arrived, kept) = (entry.place.arrived(index), entry.place.folder.appending(path: file.path))
        // In place already when the app ended between the move and the record of it.
        let found = size(of: arrived) == nil ? kept : arrived
        guard size(of: found) == file.bytes, let hash = try? hash(of: found), hash == file.sha256 else { return false }
        guard found == arrived else { return true }
        try? FileManager.default.removeItem(at: kept)
        do { try FileManager.default.moveItem(at: arrived, to: kept) } catch { return false }
        return true
    }

    private nonisolated static func size(of file: URL) -> Int64? {
        // Asked of the disk each time; a URL would remember its first answer.
        (try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false)))?[.size] as? Int64
    }

    private nonisolated static func hash(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        // Each piece is let go before the next is read.
        while try autoreleasepool(invoking: {
            try Task.checkCancellation()
            guard let piece = try handle.read(upToCount: 1 << 20), !piece.isEmpty else { return false }
            hasher.update(data: piece)
            return true
        }) {}
        return hasher.finalize().map { String($0 >> 4, radix: 16) + String($0 & 15, radix: 16) }.joined()
    }
}
