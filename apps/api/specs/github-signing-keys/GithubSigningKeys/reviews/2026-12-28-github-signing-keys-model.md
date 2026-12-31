First review of the code against the model, with its first version.

`put` is `Check` up to the device's row, `Ask` where it writes its own row, and `Added` in `add`. `settle` is `Write` and
then `Look`; what follows its last condition is `Undo`. `SigningDevicesService.remove` is `Mark`. `forgetDevice` is `Read`
and then `Erase`. `sweep` is `Sweep`, and `Drop` where it deletes a row an hour after the removal, when no request from
before it can still be under way.

The model found that a removal must not delete the row: an earlier key can still be there while a second request is
adding it again, and if the server stops in that request nothing would remember the key. That is `row-goes`.

Outside the model: a person who disconnects the account while a device is adding its key. Tau gives up its access then,
so a key that arrives after that stays until the person deletes it on GitHub.

```sha256
44972045867a91aed159b0ca0ec4b402ae473ac3d3388c8442930de18c8cc29a  apps/api/app/api/github/github-signing-keys.service.ts#GithubSigningKeysService
310666d204239f9e633fd301c89c557d1f5bc80ac40c6caef20aa8d957c69034  apps/api/app/api/signing-devices/signing-devices.service.ts#remove
```
