# Webhook authentication

Add a fail-closed authentication gate before Worker request side effects.
Register the shared secret with Telegram and document coordinated rollout.
Verify missing/wrong headers and missing/invalid configuration without body,
KV, or background access; run authenticated webhook regression coverage.
