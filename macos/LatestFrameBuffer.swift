import Foundation

struct DisplayFrameTick {
    let timestamp: TimeInterval
    let source: String
}

/// Keeps a render in flight and, at most, the newest display tick that arrived
/// behind it. Replacing the pending tick bounds both memory and presentation
/// latency when rendering is slower than the display refresh rate.
final class LatestFrameBuffer<Value> {
    typealias Consumer = (Value, @escaping () -> Void) -> Void

    private let consume: Consumer
    private var pending: Value?
    private var inFlight = false
    private var active = true

    private(set) var submittedCount = 0
    private(set) var completedCount = 0
    private(set) var replacedCount = 0

    var pendingCount: Int { pending == nil ? 0 : 1 }

    init(consume: @escaping Consumer) {
        self.consume = consume
    }

    func submit(_ value: Value) {
        guard active else { return }
        submittedCount += 1
        if inFlight {
            if pending != nil { replacedCount += 1 }
            pending = value
            return
        }
        start(value)
    }

    func cancel() {
        active = false
        pending = nil
    }

    private func start(_ value: Value) {
        inFlight = true
        consume(value) { [weak self] in
            guard let self, self.active else { return }
            self.completedCount += 1
            self.inFlight = false
            guard let next = self.pending else { return }
            self.pending = nil
            self.start(next)
        }
    }
}
