import Darwin
import Foundation

/// What the system counts against the app's memory limit, in megabytes.
nonisolated enum Footprint {
    /// Now, and the most since the app started.
    static func read() -> (now: Double, most: Double)? {
        guard let info = counts() else { return nil }
        let now = Double(info.phys_footprint) / 1_048_576
        return (now, max(now, Double(info.ledger_phys_footprint_peak) / 1_048_576))
    }

    #if DEBUG
    /// What the app itself holds: `heap` is every object, and `all` has pictures and the like as well. A machine that runs
    /// short compresses pages that the app gave back long ago, and from then on counts them as the app's. That comes to
    /// 5 to 8 MB in an app at rest, so what is compressed is left out.
    static func held() -> (heap: Double, all: Double) {
        var heap = malloc_statistics_t()
        malloc_zone_statistics(nil, &heap)
        let info = counts()
        return (Double(heap.size_in_use) / 1_048_576, Double(Int64(info?.phys_footprint ?? 0) - Int64(info?.compressed ?? 0)) / 1_048_576)
    }

    /// Whether as much is held in the last four readings as in the four from the fifth on. The first fill what is kept anyway.
    /// The least of four leaves out what the system holds for a moment.
    static func isFlat(_ readings: [(heap: Double, all: Double)]) -> String {
        func growth(_ value: ((heap: Double, all: Double)) -> Double) -> Double {
            let (early, late) = (readings[4..<8].map(value).min() ?? 0, readings.suffix(4).map(value).min() ?? 0)
            return ((late - early) * 10).rounded() / 10
        }
        let (heap, all) = (growth { $0.heap }, growth { $0.all })
        return "memory flat: \(heap < 1 && all < 4), \(heap) MB more in the heap and \(all) MB more in all"
    }
    #endif

    private static func counts() -> task_vm_info_data_t? {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(task_self_trap(), task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS ? info : nil
    }
}
