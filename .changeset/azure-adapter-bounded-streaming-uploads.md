---
"oc-azure-storage-adapter": patch
---

Make publishing faster and lighter on memory. `putDir` and `putFile` now stream each file from disk with `uploadFile` instead of reading it into memory first. `putDir` runs at most `maxConcurrentUploads` uploads at a time (new optional setting, default 64) instead of starting every file at once, and uploads the private and public copy of a file at the same time. If an upload fails, `putDir` starts no more uploads, aborts the ones in progress and waits for them before it rejects with the first error. `package.json` is still uploaded last, after every other file. `putFile` and `putFileContent` still upload the private copy before the public one.
