import CoreBluetooth
import Foundation
import RevZeroCore

/// Carries bytes between the core and one board. It knows no byte of them.
///
/// Everything runs on the main thread, where Core Bluetooth calls it because its queue is `nil`. There is no background mode, so
/// iOS stops it when the app leaves the screen, and the board stops when it hears nothing.
final class BenchBluetooth: NSObject {
    private weak var desk: BenchDesk?
    private let service: CBUUID
    private let toBoard: CBUUID
    private let fromBoard: CBUUID
    private var central: CBCentralManager?
    /// The one board that is connected or on its way. The system forgets one that nobody holds.
    private var board: CBPeripheral?
    private var way: CBCharacteristic?
    /// Boards that were left a moment ago.
    private var passed: Set<UUID> = []
    private var isLooking = false
    private var patience: Task<Void, Never>?

    init(desk: BenchDesk) {
        let names = benchService()
        (service, toBoard, fromBoard) = (CBUUID(string: names.service), CBUUID(string: names.toBoard), CBUUID(string: names.fromBoard))
        self.desk = desk
        super.init()
    }

    /// Looks for a board, until there is one. The first time the system asks the person.
    func look() {
        isLooking = true
        passed = []
        if central == nil { central = CBCentralManager(delegate: self, queue: nil) }
        scan()
    }

    /// Looks no further. A board that is linked stays so.
    func rest() {
        isLooking = false
        central?.stopScan()
        if board != nil, way == nil { drop() }
    }

    func close() {
        isLooking = false
        central?.stopScan()
        drop()
    }

    /// One write each. With an answer, because the system drops others when it has too many.
    func send(_ packets: [Data]) {
        guard let board, let way else { return }
        for packet in packets { board.writeValue(packet, for: way, type: .withResponse) }
    }

    /// It is no board of ours, or not one that this app can speak to. Another may be near, and it can have changed when it is
    /// looked at again.
    func leave() {
        guard let left = board?.identifier else { return }
        passed.insert(left)
        drop()
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            self?.passed.remove(left)
            self?.scan()
        }
    }

    private func scan() {
        guard let central, central.state == .poweredOn, isLooking, board == nil else { return }
        central.stopScan()
        central.scanForPeripherals(withServices: [service])
    }

    private func drop() {
        guard let board else { return }
        forget()
        central?.cancelPeripheralConnection(board)
        scan()
    }

    private func forget() {
        patience?.cancel()
        board?.delegate = nil
        (board, way) = (nil, nil)
        desk?.gone()
    }

    /// The system waits for a board without end.
    private func expect(_ peripheral: CBPeripheral) {
        patience?.cancel()
        patience = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard !Task.isCancelled, let self, board === peripheral, way == nil else { return }
            leave()
        }
    }
}

extension BenchBluetooth: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let radio: BenchRadio = switch central.state {
        case .poweredOn: .on
        case .poweredOff: .off
        case .unauthorized: .refused
        case .unsupported: .missing
        case .unknown, .resetting: .unknown
        @unknown default: .unknown
        }
        // The system has let go of every board by then, and says so of none.
        if radio != .on, board != nil { forget() }
        desk?.heard(radio)
        scan()
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard board == nil, isLooking, !passed.contains(peripheral.identifier) else { return }
        board = peripheral
        peripheral.delegate = self
        central.stopScan()
        central.connect(peripheral)
        expect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard peripheral === board else { return }
        peripheral.discoverServices([service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: (any Error)?) { ended(peripheral) }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: (any Error)?) { ended(peripheral) }

    private func ended(_ peripheral: CBPeripheral) {
        guard peripheral === board else { return }
        forget()
        scan()
    }
}

extension BenchBluetooth: CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
        guard peripheral === board else { return }
        guard let found = peripheral.services?.first(where: { $0.uuid == service }) else { return leave() }
        peripheral.discoverCharacteristics([toBoard, fromBoard], for: found)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: (any Error)?) {
        guard peripheral === board else { return }
        let all = service.characteristics ?? []
        guard let to = all.first(where: { $0.uuid == toBoard }), let from = all.first(where: { $0.uuid == fromBoard }) else { return leave() }
        patience?.cancel()
        way = to
        // What one packet carries, not what a long write would.
        desk?.connected(carries: peripheral.maximumWriteValueLength(for: .withoutResponse))
        // The core can have said to leave it.
        if peripheral === board { peripheral.setNotifyValue(true, for: from) }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: (any Error)?) {
        if peripheral === board, error != nil { leave() }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard peripheral === board, characteristic.uuid == fromBoard, error == nil, let bytes = characteristic.value else { return }
        desk?.heard(bytes)
    }

    /// The board was installed anew, or its firmware is gone.
    func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
        if peripheral === board { leave() }
    }
}
