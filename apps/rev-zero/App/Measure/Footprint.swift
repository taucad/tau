import Darwin
import Foundation

/// What the system counts against the app's memory limit, in megabytes.
nonisolated enum Footprint {
    /// Now, and the most since the app started.
    static func read() -> (now: Double, most: Double)? {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(task_self_trap(), task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return nil }
        let now = Double(info.phys_footprint) / 1_048_576
        return (now, max(now, Double(info.ledger_phys_footprint_peak) / 1_048_576))
    }
}
