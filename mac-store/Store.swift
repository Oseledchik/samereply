import AppKit
import StoreKit

private let productID = "app.samereply.store.removeSendDelay"

private struct Reply: Encodable {
    var status: String
    var owned = false
    var price: String?
}

private func matches(_ transaction: Transaction) -> Bool {
    transaction.productID == productID && transaction.productType == .nonConsumable
}

private func unlocked() async -> Bool {
    for await case .verified(let transaction) in Transaction.currentEntitlements {
        if matches(transaction), transaction.revocationDate == nil { return true }
    }
    return false
}

// StoreKit owns the durable entitlement. Never grant access from a local flag,
// an unverified receipt, or the fact that a redemption sheet was dismissed.
private let listen = Task {
    for await case .verified(let transaction) in Transaction.updates {
        if matches(transaction) { await transaction.finish() }
    }
}

@MainActor private func perform(_ operation: String) async throws -> Reply {
    _ = listen
    switch operation {
    case "listen":
        return Reply(status: "listening")
    case "access":
        return Reply(status: "access", owned: await unlocked())
    case "restore":
        try await AppStore.sync()
        return Reply(status: "restored", owned: await unlocked())
    case "redeem":
        guard #available(macOS 15.0, *) else { return Reply(status: "requires15") }
        guard let view = NSApp.keyWindow?.contentView else { return Reply(status: "unavailable") }
        // Electron windows don't necessarily expose an NSViewController.
        let anchor = NSViewController()
        anchor.view = NSView(frame: .zero)
        view.addSubview(anchor.view)
        defer { anchor.view.removeFromSuperview() }
        try await AppStore.presentOfferCodeRedeemSheet(from: anchor)
        return Reply(status: "redeemed", owned: await unlocked())
    case "product", "buy":
        if await unlocked() { return Reply(status: "owned", owned: true) }
        guard AppStore.canMakePayments,
              let product = try await Product.products(for: [productID]).first,
              product.id == productID, product.type == .nonConsumable
        else { return Reply(status: "unavailable") }
        if operation == "product" { return Reply(status: "product", price: product.displayPrice) }
        let result: Product.PurchaseResult
        if #available(macOS 15.2, *), let window = NSApp.keyWindow {
            result = try await product.purchase(confirmIn: window)
        } else {
            result = try await product.purchase()
        }
        switch result {
        case .success(.verified(let transaction)) where matches(transaction) && transaction.revocationDate == nil:
            await transaction.finish()
            return Reply(status: "purchased", owned: true)
        case .userCancelled: return Reply(status: "cancelled")
        case .pending: return Reply(status: "pending")
        default: return Reply(status: "unverified")
        }
    default: return Reply(status: "unavailable")
    }
}

@_cdecl("sameReplyStore")
public func sameReplyStore(_ command: UnsafePointer<CChar>, _ context: UInt,
                           _ reply: @escaping @convention(c) (UInt, UnsafePointer<CChar>) -> Void) {
    let operation = String(cString: command)
    Task { @MainActor in
        let result: Reply
        do { result = try await perform(operation) }
        catch StoreKitError.userCancelled { result = Reply(status: "cancelled") }
        catch { result = Reply(status: "unavailable") }
        let json = try? JSONEncoder().encode(result)
        String(decoding: json ?? Data("{}".utf8), as: UTF8.self).withCString { reply(context, $0) }
    }
}
