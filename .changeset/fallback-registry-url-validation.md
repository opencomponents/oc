---
"oc": patch
---

Validate the component name and the resolved URL before `~info` and `~preview` requests are forwarded to `fallbackRegistryUrl`. A name that is not a valid component name, or a name or version that resolves outside the fallback registry, now returns 404 without an outbound request. A failed connection to the fallback registry also returns 404 instead of throwing.
