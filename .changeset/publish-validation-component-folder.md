---
"oc": patch
---

`publishValidation` can now return a promise and receives `context.componentFolder`, the path of the extracted package, so registries can scan the files being published (for example for leaked secrets) before they reach storage.
