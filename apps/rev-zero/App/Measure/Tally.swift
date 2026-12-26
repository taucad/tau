import Foundation
import RevZeroCore

/// Times of one kind of work, in milliseconds. It keeps the newest few hundred, so it never grows.
nonisolated struct Tally: Codable, Sendable {
    private static let most = 256
    private(set) var count = 0
    private(set) var failures = 0
    private(set) var longest = 0.0
    private var newest: [Double] = []

    mutating func add(_ milliseconds: Double) {
        if newest.count < Self.most { newest.append(milliseconds) } else { newest[count % Self.most] = milliseconds }
        count += 1
        longest = max(longest, milliseconds)
    }

    mutating func fail() { failures += 1 }

    /// The time that so many in a hundred of the newest did not exceed.
    func time(coveringPercent percent: UInt8) -> Double? {
        let sorted = newest.sorted()
        return percentilePlace(count: UInt16(clamping: sorted.count), percent: percent).map { sorted[Int($0)] }
    }
}

/// Pictures that reached the screen while something moved on it.
nonisolated struct Pictures: Codable, Sendable {
    private(set) var count = 0
    private(set) var missed = 0
    /// Waits of over 50 ms, which anyone sees.
    private(set) var stutters = 0
    private(set) var longest = 0.0
    private(set) var seconds = 0.0

    /// Count a picture that came `gap` seconds after the one before, on a screen that shows `rate` a second.
    mutating func add(after gap: Double, rate: Int) {
        guard gap > 0, gap < 60, rate > 0 else { return }
        count += 1
        missed += Int(missedRefreshes(gap: UInt32(gap * 1_000_000), refresh: UInt32(1_000_000 / rate)))
        if gap > 0.05 { stutters += 1 }
        longest = max(longest, gap)
        seconds += gap
    }

    var perSecond: Double { seconds > 0 ? Double(count) / seconds : 0 }
    /// Of the refreshes that could have shown a new picture.
    var missedShare: Double { count > 0 ? Double(missed) / Double(count + missed) : 0 }
}
