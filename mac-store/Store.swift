import AppKit
import StoreKit

private let productID = "app.samereply.store.plus.monthly"

private struct Reply: Encodable {
    var status: String
    var owned = false
    var price: String?
    var testFreeCode: Bool?
    var expiresAt: Double?
    var jws: String?
}

private func matches(_ transaction: Transaction) -> Bool {
    transaction.productID == productID && transaction.productType == .autoRenewable
}

private func verifiedAccess(_ status: String, _ transaction: Transaction) -> Reply {
    var result = Reply(status: status, owned: true)
    result.expiresAt = transaction.expirationDate.map { $0.timeIntervalSince1970 * 1000 }
    // A simulated full-price purchase also unlocks access. Don't mistake it for a free code.
    if #available(macOS 15, *), transaction.environment == .xcode || transaction.environment == .sandbox {
        result.testFreeCode = transaction.offer?.type == .code && transaction.price == 0
    }
    return result
}

private func access(_ status: String) async -> Reply {
    for await case .verified(let transaction) in Transaction.currentEntitlements {
        if matches(transaction), transaction.revocationDate == nil { return verifiedAccess(status, transaction) }
    }
    return Reply(status: status)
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
        return await access("access")
    // Only the main process asks for this. The signed purchase never reaches the window.
    case "transaction":
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result, matches(transaction), transaction.revocationDate == nil {
                return Reply(status: "transaction", owned: true, jws: result.jwsRepresentation)
            }
        }
        return Reply(status: "transaction")
    case "restore":
        try await AppStore.sync()
        return await access("restored")
    case "redeem":
        guard #available(macOS 15.0, *) else { return Reply(status: "requires15") }
        guard let window = NSApp.keyWindow else { return Reply(status: "unavailable") }
#if compiler(>=6.4)
        if #available(macOS 27, *) {
            let result = try await AppStore.presentOfferCodeRedeemSheet(from: window, options: [])
            guard case .verified(let transaction) = result, matches(transaction), transaction.revocationDate == nil
            else { return Reply(status: "unverified") }
            await transaction.finish()
            return verifiedAccess("redeemed", transaction)
        }
#endif
        guard let view = window.contentView else { return Reply(status: "unavailable") }
        // Electron windows don't necessarily expose an NSViewController.
        let anchor = NSViewController()
        anchor.view = NSView(frame: .zero)
        view.addSubview(anchor.view)
        defer { anchor.view.removeFromSuperview() }
        try await AppStore.presentOfferCodeRedeemSheet(from: anchor)
        return await access("redeemed")
    case "product", "buy":
        let current = await access("owned")
        if current.owned { return current }
        guard AppStore.canMakePayments,
              let product = try await Product.products(for: [productID]).first,
              product.id == productID, product.type == .autoRenewable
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
            return verifiedAccess("purchased", transaction)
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
