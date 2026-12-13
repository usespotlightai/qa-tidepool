from __future__ import annotations

import hashlib
import hmac


def verify_pagerduty(secret: str, raw: bytes, header: str | None) -> bool:
    """Check an X-PagerDuty-Signature header (comma-separated `v1=<hex>` values)."""
    if not header:
        return False
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    ok = False
    for part in header.split(","):
        part = part.strip()
        if part.startswith("v1=") and hmac.compare_digest(
            part[3:].lower().encode(), expected.encode()
        ):
            ok = True
    return ok
