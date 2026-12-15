# SameReply Workflow

These instructions apply only to SameReply. Do not change IMPRIA or its repositories.

- Do not remove, hide, or disable an existing feature in any distribution without Sergey's explicit approval for that change. If a platform constraint blocks a feature, report the observed behavior and options first.
- Keep one feature set for Mac, Windows and Mac App Store. Only payment, activation and update delivery are distribution-specific by default. Check actual capabilities, not the store flag, for other features. Verify the action and its result, not just the presence of a button. Record unverified platform behavior explicitly.
- Direct downloads use one app per platform, not one build per payment method. Offer Dodo Payments and Tribute independently for the same SameReply Plus purchase. The Mac App Store build uses StoreKit.
- Verify each completed change with the relevant checks. Then make a separate commit and push it to `origin` so the history stays current. Stage only the files for that change; leave unrelated edits alone.
- Before every push, verify that `origin` points to `Oseledchik/samereply` and that GitHub reports repository ID `1493072808` with the expected visibility (private before launch, public after launch). If verification fails or a normal push is refused, report it instead of forcing the push or changing repository visibility.
- Keep user profiles, messages, credentials, backups, downloaded models, dependencies and installers out of Git. A push of source changes is not permission to publish a release or change an installation.

## Stable Mac builds

When Sergey asks to build a stable SameReply for direct Mac distribution ("собирай стаб"), do all three steps without asking again, unless he explicitly limits the request:

1. Sign the app with Developer ID Application, hardened runtime and a timestamp. Verify the signature and microphone entitlements.
2. Submit the signed app in a ZIP to Apple's notary service using the saved Keychain profile. Wait for Accepted. If interrupted, check the existing submission ID before retrying.
3. Staple and validate the app ticket. Use that same app for the update ZIP and signed DMG. Notarize, staple and validate the DMG too. Check Gatekeeper on the final DMG and the app inside both delivered files. Compute SHA-256 only after stapling.

Do not call a signed-only build ready. This does not authorize installation, publishing, uploading to the update server, or Mac App Store submission. Do not replace published files.
